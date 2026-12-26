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
  const versionStore: VersionStore = {}
  let logicalClock = 0
  let nextTransactionId = 1
  const processedCommands: Record<string, string> = {}
  const stats = createEmptyStats()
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
