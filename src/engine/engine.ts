import type { Transaction } from '../domain/transaction.ts'
import type { VersionStore } from '../domain/version.ts'
import { deepClone } from '../domain/version.ts'
import type { WalRecord, WalRecordType } from '../domain/wal.ts'
import { computeWalChecksum } from '../domain/wal.ts'
import type { EngineSnapshot, EngineStats } from '../domain/snapshot.ts'
import { computeSnapshotChecksum, createEmptyStats } from '../domain/snapshot.ts'

export interface LogicalClock {
  value: number
}

export type RecoverySource = 'fresh' | 'snapshot' | 'wal-replay' | 'import'

export interface TxnForgeSettings {
  autoCheckpoint: boolean
}

export type CommandResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; data?: unknown }

export interface TxnForgeEngine {
  logicalClock: number
  nextTransactionId: number
  transactions: Record<string, Transaction>
  versionStore: VersionStore
  wal: WalRecord[]
  walSequence: number
  snapshots: EngineSnapshot[]
  processedCommands: Record<string, string>
  settings: TxnForgeSettings
  lastRecoverySource: RecoverySource
  stats: EngineStats
}

export const AUTO_CHECKPOINT_THRESHOLD = 40

export function createTxnForgeEngine(settings?: Partial<TxnForgeSettings>): TxnForgeEngine {
  return {
    logicalClock: 0,
    nextTransactionId: 1,
    transactions: {},
    versionStore: {},
    wal: [],
    walSequence: 0,
    snapshots: [],
    processedCommands: {},
    settings: { autoCheckpoint: settings?.autoCheckpoint ?? true },
    lastRecoverySource: 'fresh',
    stats: createEmptyStats(),
  }
}

export function getCachedCommand(engine: TxnForgeEngine, commandId: unknown): CommandResult | null {
  if (typeof commandId !== 'string' || commandId.length === 0) return null
  const cached = engine.processedCommands[commandId]
  if (cached === undefined) return null
  return JSON.parse(cached) as CommandResult
}

export function cacheCommandIfValid(engine: TxnForgeEngine, commandId: unknown, result: CommandResult): void {
  if (typeof commandId === 'string' && commandId.length > 0) {
    engine.processedCommands[commandId] = JSON.stringify(result)
  }
}

export function appendWalRecordInternal(
  engine: TxnForgeEngine,
  type: WalRecordType,
  txId: string | null,
  payload: unknown,
): WalRecord {
  const sequence = engine.walSequence + 1
  engine.walSequence = sequence
  const record: WalRecord = {
    sequence,
    type,
    txId,
    payload,
    checksum: computeWalChecksum(sequence, type, txId, payload),
  }
  engine.wal.push(record)
  return record
}

export function lastCheckpointWalSequence(engine: TxnForgeEngine): number {
  if (engine.snapshots.length === 0) return 0
  return engine.snapshots[engine.snapshots.length - 1].walSequence
}

export function recordsSinceCheckpoint(engine: TxnForgeEngine): number {
  return engine.walSequence - lastCheckpointWalSequence(engine)
}

export function createSnapshotInternal(engine: TxnForgeEngine): EngineSnapshot {
  const snapshot: EngineSnapshot = {
    walSequence: engine.walSequence,
    logicalClock: engine.logicalClock,
    versionStore: deepClone(engine.versionStore),
    processedCommands: deepClone(engine.processedCommands),
    nextTransactionId: engine.nextTransactionId,
    stats: { ...engine.stats },
    checksum: '',
  }
  snapshot.checksum = computeSnapshotChecksum(snapshot)
  engine.snapshots.push(snapshot)
  return snapshot
}

export function maybeAutoCheckpoint(engine: TxnForgeEngine): void {
  if (!engine.settings.autoCheckpoint) return
  if (recordsSinceCheckpoint(engine) >= AUTO_CHECKPOINT_THRESHOLD) {
    createSnapshotInternal(engine)
  }
}

export function activeTransactionsOf(engine: TxnForgeEngine): Transaction[] {
  return Object.values(engine.transactions).filter((t) => t.status === 'active')
}
