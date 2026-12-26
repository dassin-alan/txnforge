import type { TxnForgeEngine, CommandResult } from './engine.ts'
import {
  appendWalRecordInternal,
  cacheCommandIfValid,
  getCachedCommand,
  maybeAutoCheckpoint,
} from './engine.ts'
import type { Transaction } from '../domain/transaction.ts'
import { validateWriteConflicts } from './conflicts.ts'
import { validateSerializableReads } from './serializable.ts'

export function finalizeAbort<T>(
  engine: TxnForgeEngine,
  tx: Transaction,
  reason: string,
  commandId: unknown,
  result: CommandResult<T>,
): CommandResult<T> {
  tx.status = 'aborted'
  tx.abortReason = reason
  engine.stats.abortedCount += 1
  if (reason === 'WRITE_CONFLICT') engine.stats.writeConflicts += 1
  else if (reason === 'READ_CONFLICT') engine.stats.readConflicts += 1
  else if (reason === 'PHANTOM_CONFLICT') engine.stats.phantomConflicts += 1
  appendWalRecordInternal(engine, 'TX_ABORT', tx.id, {
    txId: tx.id,
    commandId: typeof commandId === 'string' ? commandId : '',
    reason,
    result: JSON.stringify(result),
  })
  cacheCommandIfValid(engine, commandId, result)
  return result
}

export function commitTransaction(
  engine: TxnForgeEngine,
  txId: string,
  commandId: unknown,
): CommandResult<{ txId: string; commitTs: number }> {
  const cached = getCachedCommand(engine, commandId)
  if (cached) return cached as CommandResult<{ txId: string; commitTs: number }>
  const tx = engine.transactions[txId]
  if (!tx) {
    const result: CommandResult<{ txId: string; commitTs: number }> = { ok: false, error: 'TX_NOT_FOUND' }
    cacheCommandIfValid(engine, commandId, result)
    return result
  }
  if (tx.status !== 'active') {
    const result: CommandResult<{ txId: string; commitTs: number }> = { ok: false, error: 'TX_NOT_ACTIVE' }
    cacheCommandIfValid(engine, commandId, result)
    return result
  }
  const conflicts = validateWriteConflicts(engine, tx)
  if (conflicts.length > 0) {
    return finalizeAbort(engine, tx, 'WRITE_CONFLICT', commandId, {
      ok: false,
      error: 'WRITE_CONFLICT',
      data: { conflictKeys: conflicts },
    })
  }
  if (tx.isolation === 'serializable') {
    const validation = validateSerializableReads(engine, tx)
    if (validation.error === 'READ_CONFLICT') {
      return finalizeAbort(engine, tx, 'READ_CONFLICT', commandId, {
        ok: false,
        error: 'READ_CONFLICT',
        data: { details: validation.details },
      })
    }
    if (validation.error === 'PHANTOM_CONFLICT') {
      return finalizeAbort(engine, tx, 'PHANTOM_CONFLICT', commandId, {
        ok: false,
        error: 'PHANTOM_CONFLICT',
        data: { details: validation.details },
      })
    }
  }
  engine.logicalClock += 1
  const commitTs = engine.logicalClock
  const writes: Array<{ key: string; value: string | null }> = []
  for (const key of Object.keys(tx.writeSet)) {
    const pending = tx.writeSet[key]
    writes.push({ key, value: pending.value })
    if (!engine.versionStore[key]) engine.versionStore[key] = []
    engine.versionStore[key].push({
      key,
      value: pending.value,
      commitTs,
      txId,
      deleted: pending.value === null,
    })
  }
  tx.status = 'committed'
  tx.commitTs = commitTs
  engine.stats.committedCount += 1
  if (tx.isolation === 'snapshot') engine.stats.siCommittedCount += 1
  else engine.stats.serializableCommittedCount += 1
  appendWalRecordInternal(engine, 'TX_COMMIT', txId, {
    txId,
    commandId: typeof commandId === 'string' ? commandId : '',
    commitTs,
    isolation: tx.isolation,
    writes,
  })
  const result: CommandResult<{ txId: string; commitTs: number }> = { ok: true, data: { txId, commitTs } }
  cacheCommandIfValid(engine, commandId, result)
  maybeAutoCheckpoint(engine)
  return result
}

export function abortTransaction(
  engine: TxnForgeEngine,
  txId: string,
  commandId: unknown,
): CommandResult<{ txId: string }> {
  const cached = getCachedCommand(engine, commandId)
  if (cached) return cached as CommandResult<{ txId: string }>
  const tx = engine.transactions[txId]
  if (!tx) {
    const result: CommandResult<{ txId: string }> = { ok: false, error: 'TX_NOT_FOUND' }
    cacheCommandIfValid(engine, commandId, result)
    return result
  }
  if (tx.status !== 'active') {
    const result: CommandResult<{ txId: string }> = { ok: false, error: 'TX_NOT_ACTIVE' }
    cacheCommandIfValid(engine, commandId, result)
    return result
  }
  return finalizeAbort(engine, tx, 'USER_ABORT', commandId, { ok: true, data: { txId } })
}
