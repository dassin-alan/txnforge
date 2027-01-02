import type { TxnForgeEngine } from '../core/index.ts'
import { useState } from 'react'
import { previewWal, verifyWalChecksum } from '../core/index.ts'

interface WalTimelineProps {
  engine: TxnForgeEngine
  typeFilter: string
  txFilter: string
  setTypeFilter: (v: string) => void
  setTxFilter: (v: string) => void
}

const TYPES = ['TX_BEGIN', 'TX_WRITE', 'TX_DELETE', 'TX_COMMIT', 'TX_ABORT', 'VACUUM']

export function WalTimeline(props: WalTimelineProps) {
  const { engine, typeFilter, txFilter } = props
  const [position, seek] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  const end = engine.wal.length
  const offset = engine.walSequence - end
  const cut = Math.min(position ?? end, end)
  const txIds = new Set<string>()
  for (const record of engine.wal) {
    if (record.txId) txIds.add(record.txId)
  }
  const records = engine.wal
    .filter((r) => (typeFilter === 'all' || r.type === typeFilter) && (txFilter === 'all' || r.txId === txFilter))
    .slice(-300)

  return (
    <div className="panel wal-panel" data-testid="wal-timeline">
      <div className="panel-title">
        WAL Timeline
        <span className="filters">
          <select className="select" data-testid="wal-type-filter" value={typeFilter} onChange={(e) => props.setTypeFilter(e.target.value)} aria-label="filter WAL by type">
            <option value="all">all types</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <select className="select" data-testid="wal-tx-filter" value={txFilter} onChange={(e) => props.setTxFilter(e.target.value)} aria-label="filter WAL by transaction">
            <option value="all">all tx</option>
            {[...txIds].sort().map((id) => (
              <option key={id} value={id}>{id}</option>
            ))}
          </select>
        </span>
      </div>
      <details onToggle={e => setExpanded(e.currentTarget.open)}>
        <summary>Simulate a crash at sequence {offset + cut} of {engine.walSequence}</summary>
        <label>Retained records after sequence {offset}
          <input type="range" min={0} max={end} value={cut}
            onChange={(e) => seek(Number(e.target.value))} />
        </label>
        <button className="btn" onClick={() => seek(Math.max(0, cut - 1))}>Previous</button>
        <button className="btn" onClick={() => seek(Math.min(end, cut + 1))}>Next</button>
        <button className="btn" onClick={() => seek(null)}>Follow tail</button>
        {expanded && <RecoveryPreview engine={engine} cut={cut} />}
      </details>
      <div className="wal-list">
        {records.length === 0 && <div className="empty">no records</div>}
        {records.map((record) => (
          <div key={record.sequence} className="wal-row" data-testid={`wal-row-${record.sequence}`}>
            <span className="wal-seq">{record.sequence}</span>
            <span className={`wal-type wal-type-${record.type}`} data-testid={`wal-type-${record.sequence}`}>{record.type}</span>
            <span className="wal-tx">{record.txId ?? '-'}</span>
            <span className={`wal-checksum ${verifyWalChecksum(record) ? 'status-committed' : 'status-aborted'}`}>
              {verifyWalChecksum(record) ? 'checksum ok' : 'checksum bad'}
            </span>
            <span className="wal-payload muted">{JSON.stringify(record.payload).slice(0, 70)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function RecoveryPreview({ engine, cut }: { engine: TxnForgeEngine; cut: number }) {
  const state = previewWal(engine, cut)
  if (!state) return <p role="alert">Cannot reconstruct this prefix. Check the recovery snapshot and log sequence.</p>
  return (
    <div aria-live="polite">
      <p>{state.verifiedRecords} retained records verified · {state.stats.committedCount} committed · {state.stats.abortedCount} aborted</p>
      {state.corruptAtSequence !== null && <strong>Stopped at corrupt record {state.corruptAtSequence}</strong>}
      <ol style={{ maxHeight: 160, overflow: 'auto' }}>
        {Object.entries(state.versionStore).map(([key, versions]) =>
          <li key={key}>{key} · {versions.map(v =>
            v.txId + ' @' + v.commitTs + ' ' + (v.deleted ? 'deleted' : JSON.stringify(v.value))
          ).join(' → ')}</li>
        )}
      </ol>
    </div>
  )
}
