import type { TxnForgeEngine } from '../core/index.ts'
import type { Transaction } from '../core/index.ts'

interface TxManagerProps {
  engine: TxnForgeEngine
  selectedTxId: string | null
  selectedTx: Transaction | null
  onSelectTx: (id: string) => void
  onBegin: (isolation: 'snapshot' | 'serializable') => void
  onGet: () => void
  onSet: () => void
  onDelete: () => void
  onScan: () => void
  onCommit: () => void
  onAbort: () => void
  keyInput: string
  valueInput: string
  prefixInput: string
  setKeyInput: (v: string) => void
  setValueInput: (v: string) => void
  setPrefixInput: (v: string) => void
}

const STATUS_CLASS: Record<string, string> = {
  active: 'status-active',
  committed: 'status-committed',
  aborted: 'status-aborted',
}

export function TxManager(props: TxManagerProps) {
  const { engine, selectedTxId, selectedTx, onSelectTx } = props
  const transactions = Object.values(engine.transactions)
  const sorted = [...transactions].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  return (
    <div className="panel tx-manager" data-testid="tx-manager">
      <div className="panel-title">Transaction Manager</div>
      <div className="btn-row">
        <button className="btn" data-testid="begin-si" onClick={() => props.onBegin('snapshot')} aria-label="begin snapshot isolation transaction">
          Begin SI
        </button>
        <button className="btn" data-testid="begin-serializable" onClick={() => props.onBegin('serializable')} aria-label="begin serializable transaction">
          Begin SER
        </button>
      </div>
      <div className="tx-list" data-testid="tx-list">
        {sorted.length === 0 && <div className="empty">no transactions</div>}
        {sorted.map((tx) => (
          <button
            key={tx.id}
            className={`tx-row ${selectedTxId === tx.id ? 'tx-row-selected' : ''}`}
            data-testid={`tx-row-${tx.id}`}
            onClick={() => onSelectTx(tx.id)}
            aria-label={`select transaction ${tx.id}`}
          >
            <span className="tx-id">{tx.id}</span>
            <span className="tx-iso">{tx.isolation}</span>
            <span className={`tx-status ${STATUS_CLASS[tx.status] ?? ''}`}>{tx.status}</span>
          </button>
        ))}
      </div>
      <div className="tx-details" data-testid="tx-details">
        {selectedTx ? (
          <>
            <div className="detail-line">
              <span>id</span> <b data-testid="detail-id">{selectedTx.id}</b>
            </div>
            <div className="detail-line">
              <span>isolation</span> <b data-testid="detail-isolation">{selectedTx.isolation}</b>
            </div>
            <div className="detail-line">
              <span>startTs</span> <b data-testid="detail-startts">{selectedTx.startTs}</b>
            </div>
            <div className="detail-line">
              <span>status</span> <b data-testid="detail-status">{selectedTx.status}</b>
            </div>
            {selectedTx.commitTs !== null && (
              <div className="detail-line">
                <span>commitTs</span> <b data-testid="detail-committs">{selectedTx.commitTs}</b>
              </div>
            )}
            {selectedTx.abortReason && (
              <div className="detail-line">
                <span>abortReason</span> <b className="status-aborted" data-testid="detail-abortreason">{selectedTx.abortReason}</b>
              </div>
            )}
            <div className="detail-block">
              <div className="detail-label">readSet</div>
              <div data-testid="detail-readset">
                {Object.entries(selectedTx.readSet).length === 0 && <span className="empty">empty</span>}
                {Object.entries(selectedTx.readSet).map(([key, obs]) => (
                  <div key={key} className="kv-line">
                    {key} → {obs.existed ? `@${obs.observedCommitTs}` : 'absent'}
                  </div>
                ))}
              </div>
            </div>
            <div className="detail-block">
              <div className="detail-label">scanSet</div>
              <div data-testid="detail-scanset">
                {selectedTx.scanSet.length === 0 && <span className="empty">empty</span>}
                {selectedTx.scanSet.map((scan) => (
                  <div key={scan.prefix} className="kv-line">
                    "{scan.prefix}" → {scan.entries.map((e) => e.key).join(', ') || '(empty)'}
                  </div>
                ))}
              </div>
            </div>
            <div className="detail-block">
              <div className="detail-label">writeSet</div>
              <div data-testid="detail-writeset">
                {Object.entries(selectedTx.writeSet).length === 0 && <span className="empty">empty</span>}
                {Object.entries(selectedTx.writeSet).map(([key, pending]) => (
                  <div key={key} className="kv-line">
                    {key} → {pending.value === null ? '(tombstone)' : pending.value}
                  </div>
                ))}
              </div>
            </div>
          </>
        ) : (
          <div className="empty">select a transaction</div>
        )}
      </div>
      <div className="ops">
        <label className="field-label" htmlFor="key-input">key</label>
        <input id="key-input" className="input" data-testid="key-input" value={props.keyInput} onChange={(e) => props.setKeyInput(e.target.value)} aria-label="key input" />
        <label className="field-label" htmlFor="value-input">value</label>
        <input id="value-input" className="input" data-testid="value-input" value={props.valueInput} onChange={(e) => props.setValueInput(e.target.value)} aria-label="value input" />
        <div className="btn-row">
          <button className="btn" data-testid="get-btn" onClick={props.onGet} aria-label="get key value">Get</button>
          <button className="btn" data-testid="set-btn" onClick={props.onSet} aria-label="set key value">Set</button>
          <button className="btn" data-testid="delete-btn" onClick={props.onDelete} aria-label="delete key">Delete</button>
        </div>
        <label className="field-label" htmlFor="scan-input">prefix scan</label>
        <input id="scan-input" className="input" data-testid="scan-prefix-input" value={props.prefixInput} onChange={(e) => props.setPrefixInput(e.target.value)} aria-label="scan prefix input" />
        <div className="btn-row">
          <button className="btn" data-testid="scan-btn" onClick={props.onScan} aria-label="scan prefix">Scan</button>
          <button className="btn commit-btn" data-testid="commit-btn" onClick={props.onCommit} aria-label="commit transaction">Commit</button>
          <button className="btn" data-testid="abort-btn" onClick={props.onAbort} aria-label="abort transaction">Abort</button>
        </div>
      </div>
    </div>
  )
}
