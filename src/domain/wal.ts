import type { IsolationLevel } from './transaction.ts'
import { sha256Hex, stableStringify } from './version.ts'

export type WalRecordType =
  | 'TX_BEGIN'
  | 'TX_WRITE'
  | 'TX_DELETE'
  | 'TX_COMMIT'
  | 'TX_ABORT'
  | 'VACUUM'

export interface WalRecord {
  sequence: number
  type: WalRecordType
  txId: string | null
  payload: unknown
  checksum: string
}

export interface TxBeginPayload {
  txId: string
  isolation: IsolationLevel
  startTs: number
}

export interface TxWritePayload {
  txId: string
  key: string
  value: string
}

export interface TxDeletePayload {
  txId: string
  key: string
}

export interface TxCommitPayload {
  txId: string
  commandId: string
  commitTs: number
  isolation: IsolationLevel
  writes: Array<{ key: string; value: string | null }>
}

export interface TxAbortPayload {
  txId: string
  commandId: string
  reason: string
  result: string
}

export interface VacuumPayload {
  commandId: string
  safeHorizon: number
  result: string
}

export function computeWalChecksum(
  sequence: number,
  type: WalRecordType,
  txId: string | null,
  payload: unknown,
): string {
  return sha256Hex(stableStringify([sequence, type, txId, payload]))
}

export function verifyWalChecksum(record: WalRecord): boolean {
  return record.checksum === computeWalChecksum(record.sequence, record.type, record.txId, record.payload)
}
