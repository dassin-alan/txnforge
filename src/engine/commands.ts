import type { TxnForgeEngine, CommandResult } from './engine.ts'
import {
  appendWalRecordInternal,
  cacheCommandIfValid,
  getCachedCommand,
} from './engine.ts'
import type { IsolationLevel } from '../domain/transaction.ts'

export function beginTransaction(
  engine: TxnForgeEngine,
  isolation: IsolationLevel,
  commandId: unknown,
): CommandResult<{ txId: string; startTs: number }> {
  const cached = getCachedCommand(engine, commandId)
  if (cached) return cached as CommandResult<{ txId: string; startTs: number }>
  if (isolation !== 'snapshot' && isolation !== 'serializable') {
    const result: CommandResult = { ok: false, error: 'INVALID_ISOLATION' }
    cacheCommandIfValid(engine, commandId, result)
    return result
  }
  const txId = `tx-${engine.nextTransactionId}`
  engine.nextTransactionId += 1
  const startTs = engine.logicalClock
  engine.transactions[txId] = {
    id: txId,
    isolation,
    startTs,
    status: 'active',
    readSet: {},
    scanSet: [],
    writeSet: {},
    abortReason: null,
    commitTs: null,
  }
  appendWalRecordInternal(engine, 'TX_BEGIN', txId, { txId, isolation, startTs })
  const result: CommandResult<{ txId: string; startTs: number }> = { ok: true, data: { txId, startTs } }
  cacheCommandIfValid(engine, commandId, result)
  return result
}
