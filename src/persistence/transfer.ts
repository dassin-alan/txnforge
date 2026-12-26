import type { TxnForgeEngine } from '../engine/engine.ts'
import type { TxnForgeFile } from '../validation/validator.ts'
import { validateTxnForgeFile } from '../validation/validator.ts'
import { checkEngineInvariants } from '../validation/invariants.ts'
import { replayWal } from './replay.ts'
import { deepClone, stableStringify } from '../domain/version.ts'
import type { Transaction } from '../domain/transaction.ts'

export type ImportResult =
  | { ok: true; engine: TxnForgeEngine; info: { keyCount: number; logicalClock: number; source: string } }
  | { ok: false; errors: string[] }

export function exportTxnForgeFile(engine: TxnForgeEngine): TxnForgeFile {
  return {
    schemaVersion: '1.0',
    logicalClock: engine.logicalClock,
    nextTransactionId: engine.nextTransactionId,
    versionStore: deepClone(engine.versionStore),
    transactions: deepClone(Object.values(engine.transactions)),
    wal: deepClone(engine.wal),
    snapshots: deepClone(engine.snapshots),
    processedCommands: deepClone(engine.processedCommands),
    settings: { ...engine.settings },
  }
}

export function importTxnForgeFile(input: unknown, commandId?: unknown): ImportResult {
  const validation = validateTxnForgeFile(input)
  if (!validation.ok) return { ok: false, errors: validation.errors }
  const file = validation.value

  const wal = deepClone(file.wal)
  const walSequence = wal.length > 0 ? wal[wal.length - 1].sequence : 0
  const truncated = wal.length > 0 && wal[0].sequence > 1

  const replay = replayWal(wal)
  const errors: string[] = []
  if (replay.logicalClock !== file.logicalClock) {
    errors.push(`logicalClock ${file.logicalClock} is inconsistent with WAL replay (${replay.logicalClock})`)
  }
  if (replay.nextTransactionId > file.nextTransactionId) {
    errors.push(`nextTransactionId ${file.nextTransactionId} is inconsistent with WAL replay (${replay.nextTransactionId})`)
  }
  if (!truncated) {
    if (stableStringify(replay.versionStore) !== stableStringify(file.versionStore)) {
      errors.push('versionStore is inconsistent with full WAL replay')
    }
  } else {
    for (const key of Object.keys(replay.versionStore)) {
      const replayedVersions = replay.versionStore[key]
      const fileVersions = file.versionStore[key]
      if (!fileVersions) {
        errors.push(`versionStore missing key ${key} present in WAL replay`)
        continue
      }
      for (const replayed of replayedVersions) {
        const match = fileVersions.find((v) => v.commitTs === replayed.commitTs && v.value === replayed.value && v.deleted === replayed.deleted)
        if (!match) {
          errors.push(`versionStore key=${key} commitTs=${replayed.commitTs} missing from file`)
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors }

  const transactions: Record<string, Transaction> = {}
  for (const tx of file.transactions) {
    transactions[tx.id] = deepClone(tx as unknown as Transaction)
  }

  const engine: TxnForgeEngine = {
    logicalClock: file.logicalClock,
    nextTransactionId: file.nextTransactionId,
    transactions,
    versionStore: deepClone(file.versionStore),
    wal,
    walSequence,
    snapshots: deepClone(file.snapshots),
    processedCommands: deepClone(file.processedCommands),
    settings: { ...file.settings },
    lastRecoverySource: truncated ? 'snapshot' : 'import',
    stats: replay.stats,
  }

  const invariants = checkEngineInvariants(engine)
  if (!invariants.ok) return { ok: false, errors: invariants.issues }

  const info = { keyCount: Object.keys(engine.versionStore).length, logicalClock: engine.logicalClock, source: engine.lastRecoverySource }
  if (typeof commandId === 'string' && commandId.length > 0) {
    engine.processedCommands[commandId] = JSON.stringify({ ok: true, data: info })
  }
  return { ok: true, engine, info }
}
