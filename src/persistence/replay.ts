import type { TxnForgeEngine } from '../engine/engine.ts'
import { deepClone, stableStringify } from '../domain/version.ts'
import { verifySnapshot } from '../domain/snapshot.ts'
import type { EngineSnapshot } from '../domain/snapshot.ts'
import type { VersionStore } from '../domain/version.ts'
import type { WalRecord } from '../domain/wal.ts'
import type {
  TxBeginPayload,
  TxCommitPayload,
  TxAbortPayload,
  VacuumPayload,
} from '../domain/wal.ts'
import { verifyWalChecksum } from '../domain/wal.ts'
import type { IsolationLevel } from '../domain/transaction.ts'
import type { EngineStats } from '../domain/snapshot.ts'
import { createEmptyStats } from '../domain/snapshot.ts'
import { pruneStoreAtHorizon } from './vacuum.ts'

export interface ReplayOutcome {
  versionStore: VersionStore
  logicalClock: number
  nextTransactionId: number
  processedCommands: Record<string, string>
  stats: EngineStats
  appliedCommits: number
  appliedAborts: number
  appliedVacuums: number
  corruptAtSequence: number | null
  verifiedRecords: number
}

function bumpTxIdCounter(txId: string | null, nextTransactionId: number): number {
  if (typeof txId !== 'string') return nextTransactionId
  const match = /^tx-(\d+)$/.exec(txId)
  if (!match) return nextTransactionId
  return Math.max(nextTransactionId, Number(match[1]) + 1)
}

export function replayWal(records: WalRecord[]): ReplayOutcome {
  return replayFrom(records)
}

// Only the snapshot preceding the first retained record may seed a preview.
// A later checkpoint contains writes that are still in the future at earlier cuts.
type History = Pick<TxnForgeEngine, 'walSequence' | 'wal' | 'snapshots'>

export function previewWal(history: History, cut: number): ReplayOutcome | null {
  if (!Number.isSafeInteger(cut) || cut < 0 || cut > history.wal.length) return null
  const offset = history.walSequence - history.wal.length
  if (!Number.isSafeInteger(offset) || offset < 0) return null
  const base = offset === 0 ? undefined : [...history.snapshots].reverse().find(
    s => s.walSequence === offset && verifySnapshot(s),
  )
  if (offset && !base) return null
  const prefix = history.wal.slice(0, cut)
  if (prefix.some((row, i) => row.sequence !== offset + i + 1)) return null
  return replayFrom(prefix, base)
}

// A WAL only records the results of commit, abort and vacuum. A live cache
// can also contain begin, write and administrative commands. Empty IDs are
// deliberately uncached by the engine.
function preservesReceipts(expected: Record<string, string>, cache: Record<string, string>): boolean {
  return Object.entries(expected).every(([id, receipt]) => !id || cache[id] === receipt)
}

// Check every recoverable checkpoint at its own cut. Work through disjoint
// intervals so validation never rescans an ever-growing log for each snapshot.
export function checkpointsAgree(history: History & Pick<TxnForgeEngine, 'processedCommands'>): boolean {
  const offset = history.walSequence - history.wal.length
  let previous = offset ? history.snapshots.find(s => s.walSequence === offset) : undefined
  if (offset && !previous) return false
  let start = 0
  for (const checkpoint of history.snapshots) {
    const end = checkpoint.walSequence - offset
    if (end < 0) continue // Before the retained history, no independent replay exists.
    if (end < start || end > history.wal.length) return false
    const actual = replayFrom(history.wal.slice(start, end), previous)
    if (actual.corruptAtSequence !== null ||
        actual.logicalClock !== checkpoint.logicalClock ||
        actual.nextTransactionId !== checkpoint.nextTransactionId ||
        !preservesReceipts(actual.processedCommands, checkpoint.processedCommands) ||
        stableStringify(actual.versionStore) !== stableStringify(checkpoint.versionStore) ||
        stableStringify(actual.stats) !== stableStringify(checkpoint.stats)) return false
    previous = checkpoint
    start = end
  }
  const tail = replayFrom(history.wal.slice(start), previous)
  return tail.corruptAtSequence === null && preservesReceipts(tail.processedCommands, history.processedCommands)
}

function replayFrom(records: WalRecord[], base?: EngineSnapshot): ReplayOutcome {
  const versionStore: VersionStore = base ? deepClone(base.versionStore) : {}
  let logicalClock = base?.logicalClock ?? 0
  let nextTransactionId = base?.nextTransactionId ?? 1
  const processedCommands: Record<string, string> = base ? deepClone(base.processedCommands) : {}
  const stats = base ? { ...base.stats } : createEmptyStats()
  const txIsolation = new Map<string, IsolationLevel>()
  let appliedCommits = 0
  let appliedAborts = 0
  let appliedVacuums = 0
  let corruptAtSequence: number | null = null
  let verifiedRecords = 0

  for (const record of records) {
    if (!verifyWalChecksum(record)) {
      corruptAtSequence = record.sequence
      break
    }
    verifiedRecords += 1
    nextTransactionId = bumpTxIdCounter(record.txId, nextTransactionId)
    switch (record.type) {
      case 'TX_BEGIN': {
        const payload = record.payload as TxBeginPayload
        txIsolation.set(payload.txId, payload.isolation)
        break
      }
      case 'TX_WRITE':
      case 'TX_DELETE':
        break
      case 'TX_COMMIT': {
        const payload = record.payload as TxCommitPayload
        for (const write of payload.writes) {
          if (!versionStore[write.key]) versionStore[write.key] = []
          versionStore[write.key].push({
            key: write.key,
            value: write.value,
            commitTs: payload.commitTs,
            txId: payload.txId,
            deleted: write.value === null,
          })
        }
        logicalClock = Math.max(logicalClock, payload.commitTs)
        processedCommands[payload.commandId] = JSON.stringify({
          ok: true,
          data: { txId: payload.txId, commitTs: payload.commitTs },
        })
        stats.committedCount += 1
        const isolation = txIsolation.get(payload.txId) ?? payload.isolation
        if (isolation === 'snapshot') stats.siCommittedCount += 1
        else stats.serializableCommittedCount += 1
        appliedCommits += 1
        break
      }
      case 'TX_ABORT': {
        const payload = record.payload as TxAbortPayload
        processedCommands[payload.commandId] = payload.result
        stats.abortedCount += 1
        if (payload.reason === 'WRITE_CONFLICT') stats.writeConflicts += 1
        else if (payload.reason === 'READ_CONFLICT') stats.readConflicts += 1
        else if (payload.reason === 'PHANTOM_CONFLICT') stats.phantomConflicts += 1
        appliedAborts += 1
        break
      }
      case 'VACUUM': {
        const payload = record.payload as VacuumPayload
        const reclaimed = pruneStoreAtHorizon(versionStore, payload.safeHorizon)
        stats.vacuumCount += 1
        stats.versionsReclaimed += reclaimed
        processedCommands[payload.commandId] = payload.result
        appliedVacuums += 1
        break
      }
    }
  }

  return {
    versionStore,
    logicalClock,
    nextTransactionId,
    processedCommands,
    stats,
    appliedCommits,
    appliedAborts,
    appliedVacuums,
    corruptAtSequence,
    verifiedRecords,
  }
}
