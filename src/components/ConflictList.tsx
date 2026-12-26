import type { TxnForgeEngine } from '../core/index.ts'

const CONFLICT_REASONS = ['WRITE_CONFLICT', 'READ_CONFLICT', 'PHANTOM_CONFLICT']

export function ConflictList({ engine }: { engine: TxnForgeEngine }) {
  const conflicts = Object.values(engine.transactions)
    .filter((tx) => tx.status === 'aborted' && tx.abortReason !== null && CONFLICT_REASONS.includes(tx.abortReason))
    .sort((a, b) => (a.id < b.id ? -1 : 1))

  return (
    <div className="panel conflict-panel" data-testid="conflict-list">
      <div className="panel-title">Conflicts</div>
      <div className="conflict-list">
        {conflicts.length === 0 && <div className="empty">no conflicts</div>}
        {conflicts.map((tx) => (
          <div key={tx.id} className="conflict-row" data-testid={`conflict-row-${tx.id}`}>
            <span className="tx-id">{tx.id}</span>
            <span className="status-aborted">{tx.abortReason}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
