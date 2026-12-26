import type { TxnForgeEngine, CommandResult } from './engine.ts'
import {
  appendWalRecordInternal,
  cacheCommandIfValid,
  getCachedCommand,
} from './engine.ts'
import { validateKeyInput, validateValueInput } from '../domain/version.ts'

function cachedOr(engine: TxnForgeEngine, commandId: unknown): CommandResult | null {
  return getCachedCommand(engine, commandId)
}

function cacheFailure<T>(engine: TxnForgeEngine, commandId: unknown, error: string): CommandResult<T> {
  const result: CommandResult<T> = { ok: false, error }
  cacheCommandIfValid(engine, commandId, result)
  return result
}

export function setValue(
  engine: TxnForgeEngine,
  txId: string,
  key: string,
  value: string,
  commandId: unknown,
): CommandResult<{ txId: string; key: string }> {
  const cached = cachedOr(engine, commandId)
  if (cached) return cached as CommandResult<{ txId: string; key: string }>
  const keyCheck = validateKeyInput(key)
  if (!keyCheck.ok) return cacheFailure<{ txId: string; key: string }>(engine, commandId, keyCheck.error)
  const valueCheck = validateValueInput(value)
  if (!valueCheck.ok) return cacheFailure<{ txId: string; key: string }>(engine, commandId, valueCheck.error)
  const tx = engine.transactions[txId]
  if (!tx) return cacheFailure<{ txId: string; key: string }>(engine, commandId, 'TX_NOT_FOUND')
  if (tx.status !== 'active') return cacheFailure<{ txId: string; key: string }>(engine, commandId, 'TX_NOT_ACTIVE')
  appendWalRecordInternal(engine, 'TX_WRITE', txId, { txId, key: keyCheck.key, value: valueCheck.value })
  tx.writeSet[keyCheck.key] = { key: keyCheck.key, value: valueCheck.value }
  const result: CommandResult<{ txId: string; key: string }> = { ok: true, data: { txId, key: keyCheck.key } }
  cacheCommandIfValid(engine, commandId, result)
  return result
}

export function deleteValue(
  engine: TxnForgeEngine,
  txId: string,
  key: string,
  commandId: unknown,
): CommandResult<{ txId: string; key: string }> {
  const cached = cachedOr(engine, commandId)
  if (cached) return cached as CommandResult<{ txId: string; key: string }>
  const keyCheck = validateKeyInput(key)
  if (!keyCheck.ok) return cacheFailure<{ txId: string; key: string }>(engine, commandId, keyCheck.error)
  const tx = engine.transactions[txId]
  if (!tx) return cacheFailure<{ txId: string; key: string }>(engine, commandId, 'TX_NOT_FOUND')
  if (tx.status !== 'active') return cacheFailure<{ txId: string; key: string }>(engine, commandId, 'TX_NOT_ACTIVE')
  appendWalRecordInternal(engine, 'TX_DELETE', txId, { txId, key: keyCheck.key })
  tx.writeSet[keyCheck.key] = { key: keyCheck.key, value: null }
  const result: CommandResult<{ txId: string; key: string }> = { ok: true, data: { txId, key: keyCheck.key } }
  cacheCommandIfValid(engine, commandId, result)
  return result
}
