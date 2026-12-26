import {
  createTxnForgeEngine,
  beginTransaction,
  setValue,
  deleteValue,
  readValue,
  commitTransaction,
} from '../src/core/index.ts'
import type { TxnForgeEngine } from '../src/core/index.ts'

let helperCounter = 0

function nextHelperCommandId(prefix: string): string {
  helperCounter += 1
  return `${prefix}-${helperCounter}`
}

export function makeEngine(): TxnForgeEngine {
  return createTxnForgeEngine()
}

export function begin(
  engine: TxnForgeEngine,
  isolation: 'snapshot' | 'serializable' = 'snapshot',
  commandId?: string,
): string {
  const r = beginTransaction(engine, isolation, commandId ?? nextHelperCommandId('hb'))
  if (!r.ok) throw new Error(`begin failed: ${r.error}`)
  return r.data.txId
}

export function set(engine: TxnForgeEngine, txId: string, key: string, value: string, commandId: string): void {
  const r = setValue(engine, txId, key, value, commandId)
  if (!r.ok) throw new Error(`set failed: ${r.error}`)
}

export function del(engine: TxnForgeEngine, txId: string, key: string, commandId: string): void {
  const r = deleteValue(engine, txId, key, commandId)
  if (!r.ok) throw new Error(`delete failed: ${r.error}`)
}

export function commit(engine: TxnForgeEngine, txId: string, commandId: string) {
  return commitTransaction(engine, txId, commandId)
}

export function commitOk(engine: TxnForgeEngine, txId: string, commandId: string): number {
  const r = commitTransaction(engine, txId, commandId)
  if (!r.ok) throw new Error(`commit failed: ${r.error}`)
  return r.data.commitTs
}

export function read(engine: TxnForgeEngine, txId: string, key: string): string | null {
  const r = readValue(engine, txId, key)
  if (!r.ok) throw new Error(`read failed: ${r.error}`)
  return r.data.value
}

export function writeThenCommit(engine: TxnForgeEngine, key: string, value: string, commandPrefix: string): number {
  const txId = begin(engine, 'snapshot', `${commandPrefix}-b`)
  set(engine, txId, key, value, `${commandPrefix}-s`)
  return commitOk(engine, txId, `${commandPrefix}-c`)
}

export function expectNoThrow(fn: () => unknown): boolean {
  try {
    fn()
    return true
  } catch {
    return false
  }
}
