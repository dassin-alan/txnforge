import type { TxnForgeMetrics } from '../core/index.ts'

export function HeaderBar({ metrics }: { metrics: TxnForgeMetrics }) {
  return (
    <header className="header">
      <div className="header-title">
        TxnForge
        <span className="header-sub">Transaction Database Engineering Console</span>
      </div>
      <div className="header-chips">
        <span className="chip" data-testid="chip-clock">
          Clock <b data-testid="clock-value">{metrics.logicalClock}</b>
        </span>
        <span className={`chip ${metrics.integrityStatus === 'ok' ? 'chip-ok' : 'chip-bad'}`}>
          Integrity <b data-testid="integrity-badge">{metrics.integrityStatus}</b>
        </span>
        <span className="chip">
          WAL <b data-testid="wal-count-value">{metrics.walRecordCount}</b>
        </span>
        <span className="chip">
          Keys <b data-testid="keys-value">{metrics.liveKeyCount}</b>
        </span>
        <span className="chip">
          Source <b data-testid="recovery-source">{metrics.lastRecoverySource}</b>
        </span>
      </div>
    </header>
  )
}
