import type { TxnForgeEngine } from '../core/index.ts'

const STATUS_CLASS: Record<string, string> = {
  active: 'status-active',
  committed: 'status-committed',
  aborted: 'status-aborted',
}

export function TxTimeline({ engine }: { engine: TxnForgeEngine }) {
  const transactions = Object.values(engine.transactions).sort((a, b) => (a.id < b.id ? -1 : 1))
  return (
    <div className="panel timeline-panel" data-testid="tx-timeline">
      <div className="panel-title">Transaction Timeline</div>
      <div className="timeline-list">
        {transactions.length === 0 && <div className="empty">no transactions</div>}
        {transactions.map((tx) => (
          <div key={tx.id} className="timeline-row" data-testid={`timeline-row-${tx.id}`}>
            <span className="tx-id">{tx.id}</span>
            <span className="tx-iso">{tx.isolation}</span>
            <span className={`tx-status ${STATUS_CLASS[tx.status] ?? ''}`}>{tx.status}</span>
            <span className="muted">start {tx.startTs}</span>
            {tx.commitTs !== null && <span className="muted">commit {tx.commitTs}</span>}
            {tx.abortReason && <span className="status-aborted">{tx.abortReason}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}
