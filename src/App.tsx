import { useRef, useState } from 'react'
import {
  createTxnForgeEngine,
  beginTransaction,
  readValue,
  setValue,
  deleteValue,
  scanPrefix,
  commitTransaction,
  abortTransaction,
  vacuumVersions,
  crashEngine,
  restoreEngine,
  createEngineSnapshot,
  exportTxnForgeFile,
  importTxnForgeFile,
  selectTxnForgeMetrics,
  runScenario,
  SCENARIOS,
} from './core/index.ts'
import type { TxnForgeEngine, CommandResult, DurableState } from './core/index.ts'
import type { ScenarioOutcome } from './core/index.ts'
import { HeaderBar } from './components/HeaderBar.tsx'
import { TxManager } from './components/TxManager.tsx'
import { VersionView } from './components/VersionView.tsx'
import { MetricsPanel } from './components/MetricsPanel.tsx'
import { SnapshotPanel } from './components/SnapshotPanel.tsx'
import { WalTimeline } from './components/WalTimeline.tsx'
import { ConflictList } from './components/ConflictList.tsx'
import { TxTimeline } from './components/TxTimeline.tsx'
import { ScenarioPanel } from './components/ScenarioPanel.tsx'

export default function App() {
  const [engine, setEngine] = useState<TxnForgeEngine>(() => createTxnForgeEngine())
  const [, setTick] = useState(0)
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [keyInput, setKeyInput] = useState('users/alice')
  const [valueInput, setValueInput] = useState('on')
  const [prefixInput, setPrefixInput] = useState('user/')
  const [opResult, setOpResult] = useState<CommandResult | null>(null)
  const [scenario, setScenario] = useState<ScenarioOutcome | null>(null)
  const [exportText, setExportText] = useState('')
  const [importText, setImportText] = useState('')
  const [walTypeFilter, setWalTypeFilter] = useState('all')
  const [walTxFilter, setWalTxFilter] = useState('all')
  const durableRef = useRef<DurableState | null>(null)
  const cmdSeq = useRef(0)

  const bump = (): void => setTick((t) => t + 1)

  const nextCmdId = (): string => {
    cmdSeq.current += 1
    return `ui-cmd-${cmdSeq.current}`
  }

  const run = <T,>(fn: (id: string) => CommandResult<T>): CommandResult<T> => {
    const result = fn(nextCmdId())
    setOpResult(result as CommandResult)
    bump()
    return result
  }

  const metrics = selectTxnForgeMetrics(engine)

  const onBegin = (isolation: 'snapshot' | 'serializable'): void => {
    const result = run((id) => beginTransaction(engine, isolation, id))
    if (result.ok) setSelectedTxId(result.data.txId)
  }

  const onGet = (): void => {
    if (!selectedTxId) {
      setOpResult({ ok: false, error: 'NO_TX_SELECTED' })
      bump()
      return
    }
    setOpResult(readValue(engine, selectedTxId, keyInput) as CommandResult)
    bump()
  }

  const onSet = (): void => {
    if (!selectedTxId) {
      setOpResult({ ok: false, error: 'NO_TX_SELECTED' })
      bump()
      return
    }
    run((id) => setValue(engine, selectedTxId, keyInput, valueInput, id))
  }

  const onDelete = (): void => {
    if (!selectedTxId) {
      setOpResult({ ok: false, error: 'NO_TX_SELECTED' })
      bump()
      return
    }
    run((id) => deleteValue(engine, selectedTxId, keyInput, id))
  }

  const onScan = (): void => {
    if (!selectedTxId) {
      setOpResult({ ok: false, error: 'NO_TX_SELECTED' })
      bump()
      return
    }
    setOpResult(scanPrefix(engine, selectedTxId, prefixInput) as CommandResult)
    bump()
  }

  const onCommit = (): void => {
    if (!selectedTxId) {
      setOpResult({ ok: false, error: 'NO_TX_SELECTED' })
      bump()
      return
    }
    run((id) => commitTransaction(engine, selectedTxId, id))
  }

  const onAbort = (): void => {
    if (!selectedTxId) {
      setOpResult({ ok: false, error: 'NO_TX_SELECTED' })
      bump()
      return
    }
    run((id) => abortTransaction(engine, selectedTxId, id))
  }

  const onVacuum = (): void => {
    run((id) => vacuumVersions(engine, id))
  }

  const onSnapshot = (): void => {
    run((id) => createEngineSnapshot(engine, id))
  }

  const onCrash = (): void => {
    const result = run((id) => crashEngine(engine, id))
    if (result.ok) durableRef.current = result.data.durableState
  }

  const onRestore = (): void => {
    if (!durableRef.current) {
      setOpResult({ ok: false, error: 'NO_CRASH_STATE' })
      bump()
      return
    }
    const { result, engine: restored } = restoreEngine(durableRef.current, nextCmdId())
    setEngine(restored)
    setSelectedTxId(null)
    setSelectedKey(null)
    setOpResult(result as CommandResult)
    bump()
  }

  const onExport = (): void => {
    setExportText(JSON.stringify(exportTxnForgeFile(engine), null, 2))
    setOpResult({ ok: true, data: { exported: true, bytes: JSON.stringify(exportTxnForgeFile(engine)).length } })
    bump()
  }

  const onImport = (): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(importText)
    } catch {
      setOpResult({ ok: false, error: 'INVALID_JSON' })
      bump()
      return
    }
    const result = importTxnForgeFile(parsed, nextCmdId())
    if (result.ok) {
      setEngine(result.engine)
      setSelectedTxId(null)
      setSelectedKey(null)
      setOpResult({ ok: true, data: { imported: true, keyCount: result.info.keyCount, logicalClock: result.info.logicalClock } })
      bump()
    } else {
      setOpResult({ ok: false, error: 'VALIDATION_FAILED', data: { errors: result.errors.slice(0, 8) } })
      bump()
    }
  }

  const onReset = (): void => {
    durableRef.current = null
    setEngine(createTxnForgeEngine())
    setSelectedTxId(null)
    setSelectedKey(null)
    setOpResult({ ok: true, data: { reset: true } })
    setScenario(null)
    bump()
  }

  const onLoadScenario = (id: number): void => {
    const outcome = runScenario(id)
    setScenario(outcome)
    setEngine(outcome.engine)
    setSelectedTxId(null)
    setSelectedKey(null)
    setOpResult(outcome.pass ? { ok: true, data: { scenario: id, pass: outcome.pass } } : { ok: false, error: 'SCENARIO_FAILED', data: { scenario: id, pass: outcome.pass } })
    bump()
  }

  const selectedTx = selectedTxId ? engine.transactions[selectedTxId] ?? null : null

  return (
    <div className="app">
      <HeaderBar metrics={metrics} />
      <div className="toolbar" role="toolbar" aria-label="engine controls">
        <button className="btn danger" data-testid="crash-btn" onClick={onCrash} aria-label="simulate crash">
          Crash
        </button>
        <button className="btn" data-testid="restore-btn" onClick={onRestore} aria-label="restore from durable state">
          Restore
        </button>
        <button className="btn" data-testid="vacuum-btn" onClick={onVacuum} aria-label="vacuum old versions">
          Vacuum
        </button>
        <button className="btn" data-testid="snapshot-btn" onClick={onSnapshot} aria-label="create snapshot">
          Snapshot
        </button>
        <button className="btn" data-testid="export-btn" onClick={onExport} aria-label="export txnforge file">
          Export
        </button>
        <button className="btn" data-testid="import-btn" onClick={onImport} aria-label="import txnforge file">
          Import
        </button>
        <button className="btn danger" data-testid="reset-btn" onClick={onReset} aria-label="reset engine">
          Reset
        </button>
        <span className="toolbar-spacer" />
        <span className="op-result" data-testid="op-result">
          {opResult ? (opResult.ok ? 'OK' : 'ERR') + ' ' + JSON.stringify(opResult.ok ? opResult.data : { error: opResult.error, ...(opResult.data ?? {}) }) : 'idle'}
        </span>
      </div>
      <div className="main">
        <div className="col">
          <TxManager
            engine={engine}
            selectedTxId={selectedTxId}
            selectedTx={selectedTx}
            onSelectTx={setSelectedTxId}
            onBegin={onBegin}
            onGet={onGet}
            onSet={onSet}
            onDelete={onDelete}
            onScan={onScan}
            onCommit={onCommit}
            onAbort={onAbort}
            keyInput={keyInput}
            valueInput={valueInput}
            prefixInput={prefixInput}
            setKeyInput={setKeyInput}
            setValueInput={setValueInput}
            setPrefixInput={setPrefixInput}
          />
        </div>
        <div className="col center">
          <VersionView
            engine={engine}
            selectedTx={selectedTx}
            selectedKey={selectedKey}
            onSelectKey={setSelectedKey}
          />
        </div>
        <div className="col">
          <MetricsPanel metrics={metrics} />
          <SnapshotPanel engine={engine} />
          <div className="panel transfer">
            <div className="panel-title">Transfer</div>
            <button className="btn" data-testid="export-btn-2" onClick={onExport} aria-label="export to textarea">
              Refresh Export
            </button>
            <textarea
              className="transfer-area"
              data-testid="export-output"
              aria-label="exported file content"
              readOnly
              rows={5}
              value={exportText}
            />
            <textarea
              className="transfer-area"
              data-testid="import-textarea"
              aria-label="file content to import"
              rows={5}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
            />
            <button className="btn" data-testid="import-btn-2" onClick={onImport} aria-label="import from textarea">
              Import Content
            </button>
          </div>
        </div>
      </div>
      <div className="bottom">
        <WalTimeline engine={engine} typeFilter={walTypeFilter} txFilter={walTxFilter} setTypeFilter={setWalTypeFilter} setTxFilter={setWalTxFilter} />
        <ConflictList engine={engine} />
        <TxTimeline engine={engine} />
      </div>
      <div className="scenario-bar">
        <ScenarioPanel scenarios={SCENARIOS} outcome={scenario} onLoad={onLoadScenario} />
      </div>
    </div>
  )
}
