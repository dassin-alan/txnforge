import type { TxnForgeEngine } from '../core/index.ts'
import { verifySnapshot } from '../core/index.ts'

export function SnapshotPanel({ engine }: { engine: TxnForgeEngine }) {
  const snapshots = [...engine.snapshots].reverse()
  return (
    <div className="panel snapshot-panel" data-testid="snapshot-panel">
      <div className="panel-title">Snapshots</div>
      <div className="snapshot-list" data-testid="snapshot-list">
        {snapshots.length === 0 && <div className="empty">no snapshots</div>}
        {snapshots.map((snapshot, index) => (
          <div key={`${snapshot.walSequence}-${index}`} className="snapshot-row" data-testid={`snapshot-row-${index}`}>
            <span className={`chip ${verifySnapshot(snapshot) ? 'chip-ok' : 'chip-bad'}`}>{verifySnapshot(snapshot) ? 'valid' : 'corrupt'}</span>
            <span>wal@{snapshot.walSequence}</span>
            <span>clock {snapshot.logicalClock}</span>
            <span className="muted">{snapshot.checksum.slice(0, 12)}…</span>
          </div>
        ))}
      </div>
    </div>
  )
}
