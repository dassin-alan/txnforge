import type { TxnForgeEngine, Transaction } from '../core/index.ts'
import { sortedStoreKeys, latestVersion, readVisibleVersion } from '../core/index.ts'

interface VersionViewProps {
  engine: TxnForgeEngine
  selectedTx: Transaction | null
  selectedKey: string | null
  onSelectKey: (key: string) => void
}

export function VersionView(props: VersionViewProps) {
  const { engine, selectedTx, selectedKey, onSelectKey } = props
  const keys = sortedStoreKeys(engine.versionStore)
  const history = selectedKey ? (engine.versionStore[selectedKey] ?? []) : []

  const visibleCommitTs = selectedTx && selectedTx.status === 'active' && selectedKey
    ? (() => {
        const v = readVisibleVersion(engine.versionStore, selectedKey, selectedTx.startTs)
        return v ? v.commitTs : null
      })()
    : null

  return (
    <div className="panel version-view" data-testid="version-view">
      <div className="panel-title">Key / Version Inspector</div>
      <div className="key-list" data-testid="key-list">
        {keys.length === 0 && <div className="empty">no keys</div>}
        {keys.map((key) => {
          const latest = latestVersion(engine.versionStore, key)
          return (
            <button
              key={key}
              className={`key-row ${selectedKey === key ? 'key-row-selected' : ''}`}
              data-testid={`key-item-${key}`}
              onClick={() => onSelectKey(key)}
              aria-label={`inspect key ${key}`}
            >
              <span className="key-name">{key}</span>
              <span className={`key-state ${latest?.deleted ? 'status-aborted' : 'status-committed'}`}>
                {latest?.deleted ? 'deleted' : latest?.value}
              </span>
              <span className="key-count">{engine.versionStore[key]?.length ?? 0}v</span>
            </button>
          )
        })}
      </div>
      <div className="version-history">
        <div className="panel-title small">Version History{selectedKey ? ` — ${selectedKey}` : ''}</div>
        {!selectedKey && <div className="empty">select a key</div>}
        {selectedKey && history.length === 0 && <div className="empty">no versions</div>}
        {selectedKey && (
          <table className="table" data-testid="version-history">
            <thead>
              <tr>
                <th>commitTs</th>
                <th>txId</th>
                <th>value</th>
                <th>deleted</th>
                <th>visible-to-selected-tx?</th>
              </tr>
            </thead>
            <tbody>
              {history.map((version, index) => {
                const isVisibleToTx = selectedTx && selectedTx.status === 'active'
                  ? version.commitTs === visibleCommitTs
                  : version === history[history.length - 1] && !version.deleted
                const live = !version.deleted && version === history[history.length - 1]
                return (
                  <tr key={`${version.commitTs}-${index}`} data-testid={`version-row-${index}`}>
                    <td>{version.commitTs}</td>
                    <td>{version.txId}</td>
                    <td>{version.value === null ? '(tombstone)' : version.value}</td>
                    <td>{version.deleted ? 'true' : 'false'}</td>
                    <td>
                      <span className={isVisibleToTx ? 'status-committed' : 'muted'} data-testid={`visibility-${index}`}>
                        {selectedTx ? (isVisibleToTx ? 'yes' : 'no') : live ? 'live' : '-'}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
