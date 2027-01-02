import type { TxnForgeEngine, TxnForgeSettings, CommandResult } from '../engine/engine.ts'
import {
  activeTransactionsOf,
  cacheCommandIfValid,
  createTxnForgeEngine,
  getCachedCommand,
} from '../engine/engine.ts'
import type { EngineSnapshot } from '../domain/snapshot.ts'
import { verifySnapshot } from '../domain/snapshot.ts'
import type { WalRecord } from '../domain/wal.ts'
import type { IsolationLevel } from '../domain/transaction.ts'
import type { VersionStore } from '../domain/version.ts'
import { deepClone } from '../domain/version.ts'
import type { TxBeginPayload, TxCommitPayload, TxAbortPayload, VacuumPayload } from '../domain/wal.ts'
import { verifyWalChecksum } from '../domain/wal.ts'
import { pruneStoreAtHorizon } from './vacuum.ts'

export interface DurableState {
  snapshots: EngineSnapshot[]
  wal: WalRecord[]
  settings: TxnForgeSettings
}

export interface RestoreInfo {
  recoverySource: 'snapshot' | 'wal-replay'
  baseWalSequence: number
  baseSnapshotIndex: number | null
  replayedRecords: number
  corruptAtSequence: number | null
  keyCount: number
  logicalClock: number
}

export function crashEngine(
  engine: TxnForgeEngine,
  commandId: unknown,
): CommandResult<{ durableState: DurableState; walRecords: number; snapshotCount: number; activeTransactionsLost: number }> {
  const cached = getCachedCommand(engine, commandId)
  if (cached) {
    return cached as CommandResult<{
      durableState: DurableState
      walRecords: number
      snapshotCount: number
      activeTransactionsLost: number
    }>
  }
  const durableState: DurableState = {
    snapshots: deepClone(engine.snapshots),
    wal: deepClone(engine.wal),
    settings: { ...engine.settings },
  }
  const result: CommandResult<{
    durableState: DurableState
    walRecords: number
    snapshotCount: number
    activeTransactionsLost: number
  }> = {
    ok: true,
    data: {
      durableState,
      walRecords: engine.wal.length,
      snapshotCount: engine.snapshots.length,
      activeTransactionsLost: activeTransactionsOf(engine).length,
    },
  }
  cacheCommandIfValid(engine, commandId, result)
  return result
}

interface ReplayableState {
  versionStore: VersionStore
  logicalClock: number
  nextTransactionId: number
  processedCommands: Record<string, string>
  stats: {
    committedCount: number
    abortedCount: number
    siCommittedCount: number
    serializableCommittedCount: number
    writeConflicts: number
    readConflicts: number
    phantomConflicts: number
    vacuumCount: number
    versionsReclaimed: number
  }
}

function applyWalRecordToState(state: ReplayableState, record: WalRecord, txIsolation: Map<string, IsolationLevel>): void {
  const match = typeof record.txId === 'string' ? /^tx-(\d+)$/.exec(record.txId) : null
  if (match) state.nextTransactionId = Math.max(state.nextTransactionId, Number(match[1]) + 1)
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
        if (!state.versionStore[write.key]) state.versionStore[write.key] = []
        state.versionStore[write.key].push({
          key: write.key,
          value: write.value,
          commitTs: payload.commitTs,
          txId: payload.txId,
          deleted: write.value === null,
        })
      }
      state.logicalClock = Math.max(state.logicalClock, payload.commitTs)
      state.processedCommands[payload.commandId] = JSON.stringify({
        ok: true,
        data: { txId: payload.txId, commitTs: payload.commitTs },
      })
      state.stats.committedCount += 1
      const isolation = txIsolation.get(payload.txId) ?? payload.isolation
      if (isolation === 'snapshot') state.stats.siCommittedCount += 1
      else state.stats.serializableCommittedCount += 1
      break
    }
    case 'TX_ABORT': {
      const payload = record.payload as TxAbortPayload
      state.processedCommands[payload.commandId] = payload.result
      state.stats.abortedCount += 1
      if (payload.reason === 'WRITE_CONFLICT') state.stats.writeConflicts += 1
      else if (payload.reason === 'READ_CONFLICT') state.stats.readConflicts += 1
      else if (payload.reason === 'PHANTOM_CONFLICT') state.stats.phantomConflicts += 1
      break
    }
    case 'VACUUM': {
      const payload = record.payload as VacuumPayload
      const reclaimed = pruneStoreAtHorizon(state.versionStore, payload.safeHorizon)
      state.stats.vacuumCount += 1
      state.stats.versionsReclaimed += reclaimed
      state.processedCommands[payload.commandId] = payload.result
      break
    }
  }
}

export function restoreEngine(
  durableState: DurableState,
  commandId: unknown,
): { result: CommandResult<RestoreInfo>; engine: TxnForgeEngine } {
  const ordered = [...durableState.snapshots].sort((a, b) => a.walSequence - b.walSequence)
  let baseIndex: number | null = null
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (verifySnapshot(ordered[i])) {
      baseIndex = i
      break
    }
  }

  let engine: TxnForgeEngine
  let recoverySource: 'snapshot' | 'wal-replay'
  let baseWalSequence: number
  let baseSnapshotIndex: number | null

  if (baseIndex !== null) {
    const base = ordered[baseIndex]
    recoverySource = 'snapshot'
    baseWalSequence = base.walSequence
    baseSnapshotIndex = baseIndex
    engine = {
      logicalClock: base.logicalClock,
      nextTransactionId: base.nextTransactionId,
      transactions: {},
      versionStore: deepClone(base.versionStore),
      wal: [],
      walSequence: base.walSequence,
      snapshots: ordered.filter((s, i) => i <= baseIndex && verifySnapshot(s)).map((s) => deepClone(s)),
      processedCommands: deepClone(base.processedCommands),
      settings: { ...durableState.settings },
      lastRecoverySource: 'snapshot',
      stats: { ...base.stats },
    }
  } else {
    recoverySource = 'wal-replay'
    baseWalSequence = 0
    baseSnapshotIndex = null
    engine = createTxnForgeEngine(durableState.settings)
    engine.lastRecoverySource = 'wal-replay'
  }

  const tail = durableState.wal.filter((r) => r.sequence > baseWalSequence)
  const txIsolation = new Map<string, IsolationLevel>()
  let replayedRecords = 0
  let corruptAtSequence: number | null = null
  for (const record of tail) {
    const expected = baseWalSequence + replayedRecords + 1
    if (record.sequence !== expected || !verifyWalChecksum(record)) {
      corruptAtSequence = expected
      break
    }
    replayedRecords += 1
    applyWalRecordToState(engine, record, txIsolation)
  }
  engine.wal = tail.slice(0, replayedRecords)
  engine.walSequence = engine.wal.length > 0 ? engine.wal[engine.wal.length - 1].sequence : baseWalSequence

  const info: RestoreInfo = {
    recoverySource,
    baseWalSequence,
    baseSnapshotIndex,
    replayedRecords,
    corruptAtSequence,
    keyCount: Object.keys(engine.versionStore).length,
    logicalClock: engine.logicalClock,
  }
  const result: CommandResult<RestoreInfo> = { ok: true, data: info }
  cacheCommandIfValid(engine, commandId, result)
  return { result, engine }
}
