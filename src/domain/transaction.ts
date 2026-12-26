export type IsolationLevel = 'snapshot' | 'serializable'

export type TransactionStatus = 'active' | 'committed' | 'aborted'

export interface ReadObservation {
  key: string
  observedCommitTs: number | null
  existed: boolean
}

export interface PrefixScanObservation {
  prefix: string
  entries: Array<{ key: string; commitTs: number }>
}

export interface PendingWrite {
  key: string
  value: string | null
}

export interface Transaction {
  id: string
  isolation: IsolationLevel
  startTs: number
  status: TransactionStatus
  readSet: Record<string, ReadObservation>
  scanSet: PrefixScanObservation[]
  writeSet: Record<string, PendingWrite>
  abortReason: string | null
  commitTs: number | null
}
