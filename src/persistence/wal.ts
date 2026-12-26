import type { TxnForgeEngine } from '../engine/engine.ts'
import { appendWalRecordInternal } from '../engine/engine.ts'
import type { WalRecord, WalRecordType } from '../domain/wal.ts'

export { verifyWalChecksum } from '../domain/wal.ts'

export function appendWalRecord(
  engine: TxnForgeEngine,
  type: WalRecordType,
  txId: string | null,
  payload: unknown,
): WalRecord {
  return appendWalRecordInternal(engine, type, txId, payload)
}
