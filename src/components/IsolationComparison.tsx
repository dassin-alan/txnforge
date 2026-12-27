import { useId, useMemo, useState } from 'react'
import {
  DOCTOR_KEYS,
  runIsolationComparison,
  serializeIsolationComparison,
} from '../scenarios/isolationComparison.ts'
import type {
  CommitOrder,
  IsolationComparisonResult,
  IsolationModeRun,
  IsolationStepRecord,
  TransactionStepStatus,
  TxActor,
} from '../scenarios/isolationComparison.ts'
import './IsolationComparison.css'

export interface IsolationComparisonProps {
  defaultExpanded?: boolean
}

type ExportFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'ok'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string }

type ComparisonLoadState =
  | { readonly ok: true; readonly result: IsolationComparisonResult }
  | { readonly ok: false; readonly message: string }

function formatValue(value: string | null): string {
  return value === null ? 'absent' : value
}

function shortHash(hash: string): string {
  return hash.slice(0, 10)
}

function getTxBadgeClass(status: TransactionStepStatus['status']): string {
  switch (status) {
    case 'committed':
      return 'iso-cmp-badge iso-cmp-badge-ok'
    case 'aborted':
      return 'iso-cmp-badge iso-cmp-badge-bad'
    case 'active':
      return 'iso-cmp-badge iso-cmp-badge-warn'
    case 'pending':
      return 'iso-cmp-badge iso-cmp-badge-muted'
  }
}

function getTxBadgeText(tx: TransactionStepStatus): string {
  if (tx.status === 'committed' && tx.commitTs !== null) return `committed @${tx.commitTs}`
  if (tx.status === 'aborted' && tx.abortReason !== null) return `aborted · ${tx.abortReason}`
  return tx.status
}

function getModeStepVerdict(run: IsolationModeRun, step: IsolationStepRecord): {
  label: string
  className: string
} {
  if (!step.ok && step.error !== null) {
    return { label: `CONFLICT · ${step.error}`, className: 'iso-cmp-badge iso-cmp-badge-bad' }
  }
  if (!step.constraint.preserved) {
    return { label: 'WRITE SKEW · VIOLATED', className: 'iso-cmp-badge iso-cmp-badge-bad' }
  }
  if (step.stepIndex === run.steps.length - 1) {
    return { label: 'CONSTRAINT PRESERVED', className: 'iso-cmp-badge iso-cmp-badge-ok' }
  }
  return { label: 'IN PROGRESS', className: 'iso-cmp-badge iso-cmp-badge-info' }
}

interface ModeSummaryCardProps {
  title: string
  run: IsolationModeRun
  step: IsolationStepRecord
  testId: string
}

function ModeSummaryCard({ title, run, step, testId }: ModeSummaryCardProps) {
  const verdict = getModeStepVerdict(run, step)
  const actors: readonly TxActor[] = ['T1', 'T2']

  return (
    <article className="iso-cmp-card" data-testid={testId}>
      <header className="iso-cmp-card-head">
        <h4 className="iso-cmp-card-title">{title}</h4>
        <span className={verdict.className}>{verdict.label}</span>
      </header>

      <div className="iso-cmp-step-box">
        <div className="iso-cmp-label">Step {step.stepIndex} result</div>
        <div className="iso-cmp-step-op">{step.label}</div>
        <div className={step.ok ? 'iso-cmp-outcome' : 'iso-cmp-outcome iso-cmp-outcome-err'}>
          {step.outcome}
        </div>
        {step.conflictDetails.length > 0 && (
          <ul className="iso-cmp-detail-list">
            {step.conflictDetails.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="iso-cmp-section">
        <div className="iso-cmp-label">Transactions at step {step.stepIndex}</div>
        <div className="iso-cmp-tx-list">
          {actors.map((actor) => {
            const tx = step.txStatuses[actor]
            return (
              <div className="iso-cmp-tx-row" key={actor}>
                <span className="iso-cmp-tx-actor">
                  {actor}
                  {tx.txId ? ` (${tx.txId})` : ''}
                </span>
                <span className={getTxBadgeClass(tx.status)}>{getTxBadgeText(tx)}</span>
              </div>
            )
          })}
        </div>
      </div>

      <div className="iso-cmp-section">
        <div className="iso-cmp-label">Committed state at step {step.stepIndex}</div>
        <div className="iso-cmp-kv-grid">
          {DOCTOR_KEYS.map((key) => {
            const value = step.committedState[key]
            const commitTs = step.committedVersions[key]
            const isOff = value === 'off'
            return (
              <div className="iso-cmp-kv-item" key={key}>
                <span className="iso-cmp-kv-key">{key}</span>
                <span className={isOff ? 'iso-cmp-kv-val iso-cmp-kv-off' : 'iso-cmp-kv-val'}>
                  {formatValue(value)}
                  {commitTs !== null ? ` @${commitTs}` : ''}
                </span>
              </div>
            )
          })}
        </div>
        <div className="iso-cmp-constraint-row">
          <span>On-call: {step.constraint.onCallCount}/2</span>
          <span
            className={
              step.constraint.preserved
                ? 'iso-cmp-badge iso-cmp-badge-ok'
                : 'iso-cmp-badge iso-cmp-badge-bad'
            }
          >
            {step.constraint.preserved ? 'PRESERVED' : 'VIOLATED'}
          </span>
        </div>
      </div>

      <footer className="iso-cmp-card-foot">
        <span>clock {step.logicalClock}</span>
        <span>WAL {step.walLength}</span>
        <span>invariants: {run.invariants.ok ? 'ok' : `issues:${run.invariants.issues.length}`}</span>
      </footer>
    </article>
  )
}

interface FinalOutcomeStripProps {
  comparison: IsolationComparisonResult
}

function FinalOutcomeStrip({ comparison }: FinalOutcomeStripProps) {
  const modes: ReadonlyArray<{ title: string; run: IsolationModeRun; key: 'snapshot' | 'serializable' }> = [
    { title: 'Snapshot Isolation', run: comparison.snapshot, key: 'snapshot' },
    { title: 'Serializable OCC', run: comparison.serializable, key: 'serializable' },
  ]

  return (
    <section className="iso-cmp-final" aria-label="Conflicts and final values">
      <div className="iso-cmp-label">Conflicts and final values ({comparison.commitOrderLabel})</div>
      <div className="iso-cmp-final-grid">
        {modes.map(({ title, run, key }) => (
          <div className="iso-cmp-final-card" key={key} data-testid={`isolation-final-${key}`}>
            <div className="iso-cmp-final-head">
              <span className="iso-cmp-final-title">{title}</span>
              <span
                className={
                  run.finalConstraint.preserved
                    ? 'iso-cmp-badge iso-cmp-badge-ok'
                    : 'iso-cmp-badge iso-cmp-badge-bad'
                }
              >
                {run.finalConstraint.preserved ? 'VALID' : 'WRITE SKEW'}
              </span>
            </div>

            <div className="iso-cmp-kv-grid">
              {DOCTOR_KEYS.map((doctorKey) => {
                const value = run.finalValues[doctorKey]
                const ts = run.finalCommitTs[doctorKey]
                return (
                  <div className="iso-cmp-kv-item" key={doctorKey}>
                    <span className="iso-cmp-kv-key">{doctorKey}</span>
                    <span className={value === 'off' ? 'iso-cmp-kv-val iso-cmp-kv-off' : 'iso-cmp-kv-val'}>
                      {formatValue(value)}
                      {ts !== null ? ` @${ts}` : ''}
                    </span>
                  </div>
                )
              })}
            </div>

            <div className="iso-cmp-conflicts" data-testid={`isolation-conflicts-${key}`}>
              {run.conflicts.length === 0 ? (
                <div className="iso-cmp-muted">Conflicts: none (READ_CONFLICT: {run.metrics.readConflictCount})</div>
              ) : (
                run.conflicts.map((conflict) => (
                  <div className="iso-cmp-conflict-item" key={`${conflict.txId}-${conflict.stepIndex}`}>
                    <div>
                      <span className="iso-cmp-badge iso-cmp-badge-bad">{conflict.reason}</span>{' '}
                      <span>
                        {conflict.actor} ({conflict.txId}) at step {conflict.stepIndex}
                      </span>
                    </div>
                    {conflict.details.map((detail) => (
                      <div className="iso-cmp-conflict-detail" key={detail}>
                        {detail}
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>

            <div className="iso-cmp-hashes">
              <span>store #{shortHash(run.storeHash)}</span>
              <span>wal #{shortHash(run.walHash)}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

interface SynchronizedTimelineProps {
  comparison: IsolationComparisonResult
  currentStep: number
  onSelectStep: (stepIndex: number) => void
}

function SynchronizedTimeline({
  comparison,
  currentStep,
  onSelectStep,
}: SynchronizedTimelineProps) {
  return (
    <section className="iso-cmp-timeline-wrap" aria-label="Synchronized step timeline">
      <div className="iso-cmp-timeline-head">
        <span className="iso-cmp-label">Synchronized step timeline</span>
        <span className="iso-cmp-muted">Select a row or press Enter to inspect both modes</span>
      </div>
      <div className="iso-cmp-timeline-cols" aria-hidden="true">
        <span>Step</span>
        <span>Shared operation</span>
        <span>Snapshot</span>
        <span>Serializable</span>
      </div>
      <ol className="iso-cmp-timeline" data-testid="isolation-timeline">
        {comparison.snapshot.steps.map((snapStep, idx) => {
          const serStep = comparison.serializable.steps[idx]
          const isCurrent = idx === currentStep
          const isDivergent = comparison.divergentFromStep === idx
          const rowClasses = [
            'iso-cmp-step-btn',
            isCurrent ? 'iso-cmp-step-active' : '',
            isDivergent ? 'iso-cmp-step-divergent' : '',
          ]
            .filter(Boolean)
            .join(' ')

          return (
            <li key={snapStep.operationId} className="iso-cmp-step-item">
              <button
                type="button"
                className={rowClasses}
                data-testid={`isolation-timeline-step-${idx}`}
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => onSelectStep(idx)}
              >
                <span className="iso-cmp-cell-num">
                  #{idx}
                  {isDivergent && <span className="iso-cmp-badge iso-cmp-badge-warn">DIVERGES</span>}
                </span>
                <span className="iso-cmp-cell-op">{snapStep.label}</span>
                <span className={snapStep.ok ? 'iso-cmp-cell-snap' : 'iso-cmp-cell-err'}>
                  <span className="iso-cmp-mobile-tag">SI:</span> {snapStep.outcome}
                </span>
                <span className={serStep.ok ? 'iso-cmp-cell-ser' : 'iso-cmp-cell-err'}>
                  <span className="iso-cmp-mobile-tag">SER:</span> {serStep.outcome}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function IsolationComparison({ defaultExpanded = false }: IsolationComparisonProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [commitOrder, setCommitOrder] = useState<CommitOrder>('t1-first')
  const [stepIndex, setStepIndex] = useState(0)
  const [showPreview, setShowPreview] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const [exportFeedback, setExportFeedback] = useState<ExportFeedback>({ kind: 'idle' })
  const bodyId = useId()
  const sliderId = useId()
  const headingId = useId()

  const loadState: ComparisonLoadState = useMemo(() => {
    void retryCount
    try {
      return { ok: true, result: runIsolationComparison(commitOrder) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, message }
    }
  }, [commitOrder, retryCount])

  const previewJson = useMemo(() => {
    if (!showPreview || !loadState.ok) return ''
    return serializeIsolationComparison(loadState.result)
  }, [showPreview, loadState])

  const handleOrderChange = (nextOrder: CommitOrder): void => {
    setCommitOrder(nextOrder)
    setExportFeedback({ kind: 'idle' })
  }

  const handleExportJson = (): void => {
    if (!loadState.ok) return
    const fileName = `txnforge-write-skew-${loadState.result.commitOrder}.json`
    try {
      const json = serializeIsolationComparison(loadState.result)
      if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('Browser file download API is unavailable')
      }
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      try {
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = fileName
        anchor.rel = 'noopener'
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
      } finally {
        window.setTimeout(() => {
          URL.revokeObjectURL(url)
        }, 1000)
      }
      setExportFeedback({ kind: 'ok', message: `Exported ${fileName} (${json.length} bytes)` })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setShowPreview(true)
      setExportFeedback({
        kind: 'error',
        message: `Download failed: ${message}. Opened JSON preview below.`,
      })
    }
  }

  const handleCopyJson = async (): Promise<void> => {
    if (!loadState.ok) return
    try {
      const json = serializeIsolationComparison(loadState.result)
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard API is unavailable')
      }
      await navigator.clipboard.writeText(json)
      setExportFeedback({ kind: 'ok', message: `Copied JSON (${json.length} bytes)` })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setShowPreview(true)
      setExportFeedback({
        kind: 'error',
        message: `Copy failed: ${message}. Copy manually from the JSON preview.`,
      })
    }
  }

  const summaryBadge = loadState.ok
    ? `SI: ${loadState.result.snapshot.finalConstraint.preserved ? 'valid' : 'off/off'} · SER: ${
        loadState.result.serializable.conflicts[0]?.reason ?? 'ok'
      }`
    : 'engine error'

  const maxStep = loadState.ok ? loadState.result.snapshot.steps.length - 1 : 0
  const clampedStep = Math.min(Math.max(stepIndex, 0), maxStep)

  return (
    <section
      className="iso-cmp"
      aria-labelledby={headingId}
      data-testid="isolation-comparison"
    >
      <div className="iso-cmp-header">
        <div className="iso-cmp-heading-group">
          <h3 id={headingId} className="iso-cmp-title">
            Write Skew Lab
          </h3>
          <span className="iso-cmp-subtitle">snapshot vs serializable · real engine</span>
          <span className="iso-cmp-header-summary">{summaryBadge}</span>
        </div>
        <button
          type="button"
          className="iso-cmp-btn iso-cmp-toggle"
          data-testid="isolation-comparison-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? 'Collapse' : 'Expand'}
        </button>
      </div>

      {expanded && (
        <div id={bodyId} className="iso-cmp-body" data-testid="isolation-comparison-body">
          {!loadState.ok ? (
            <div className="iso-cmp-error" role="alert">
              <div className="iso-cmp-error-title">Failed to run isolation comparison</div>
              <div className="iso-cmp-error-msg">{loadState.message}</div>
              <button
                type="button"
                className="iso-cmp-btn"
                onClick={() => setRetryCount((count) => count + 1)}
              >
                Retry
              </button>
            </div>
          ) : (
            (() => {
              const comparison = loadState.result
              const snapStep = comparison.snapshot.steps[clampedStep]
              const serStep = comparison.serializable.steps[clampedStep]

              return (
                <>
                  <p className="iso-cmp-rule">
                    <strong>Invariant:</strong> {comparison.constraintRule}
                  </p>

                  <div className="iso-cmp-toolbar">
                    <div className="iso-cmp-btn-group" role="group" aria-label="Commit order">
                      <button
                        type="button"
                        className={`iso-cmp-btn ${commitOrder === 't1-first' ? 'iso-cmp-btn-active' : ''}`}
                        data-testid="isolation-order-t1-first"
                        aria-pressed={commitOrder === 't1-first'}
                        onClick={() => handleOrderChange('t1-first')}
                      >
                        T1 commits first
                      </button>
                      <button
                        type="button"
                        className={`iso-cmp-btn ${commitOrder === 't2-first' ? 'iso-cmp-btn-active' : ''}`}
                        data-testid="isolation-order-t2-first"
                        aria-pressed={commitOrder === 't2-first'}
                        onClick={() => handleOrderChange('t2-first')}
                      >
                        T2 commits first
                      </button>
                    </div>

                    <div className="iso-cmp-btn-group" role="group" aria-label="Export actions">
                      <button
                        type="button"
                        className="iso-cmp-btn iso-cmp-btn-primary"
                        data-testid="isolation-export-btn"
                        onClick={handleExportJson}
                      >
                        Export JSON
                      </button>
                      <button
                        type="button"
                        className="iso-cmp-btn"
                        data-testid="isolation-preview-btn"
                        aria-expanded={showPreview}
                        onClick={() => setShowPreview((prev) => !prev)}
                      >
                        {showPreview ? 'Hide JSON' : 'Preview JSON'}
                      </button>
                    </div>
                  </div>

                  {exportFeedback.kind !== 'idle' && (
                    <div
                      className={
                        exportFeedback.kind === 'ok'
                          ? 'iso-cmp-status iso-cmp-status-ok'
                          : 'iso-cmp-status iso-cmp-status-err'
                      }
                      role="status"
                      aria-live="polite"
                      data-testid="isolation-export-status"
                    >
                      {exportFeedback.message}
                    </div>
                  )}

                  {showPreview && (
                    <div className="iso-cmp-preview-box">
                      <div className="iso-cmp-preview-head">
                        <span className="iso-cmp-muted">
                          Deterministic JSON payload ({previewJson.length} bytes)
                        </span>
                        <button
                          type="button"
                          className="iso-cmp-btn"
                          data-testid="isolation-copy-btn"
                          onClick={() => {
                            void handleCopyJson()
                          }}
                        >
                          Copy JSON
                        </button>
                      </div>
                      <textarea
                        className="iso-cmp-preview"
                        data-testid="isolation-json-preview"
                        aria-label="Serialized isolation comparison JSON"
                        readOnly
                        rows={8}
                        value={previewJson}
                      />
                    </div>
                  )}

                  <div className="iso-cmp-scrubber">
                    <div className="iso-cmp-scrubber-top">
                      <label htmlFor={sliderId} className="iso-cmp-step-label">
                        Step {clampedStep} / {maxStep}: <span>{snapStep.label}</span>
                      </label>
                      <div className="iso-cmp-btn-group" role="group" aria-label="Timeline step controls">
                        <button
                          type="button"
                          className="iso-cmp-btn"
                          data-testid="isolation-step-reset"
                          disabled={clampedStep === 0}
                          onClick={() => setStepIndex(0)}
                        >
                          Reset
                        </button>
                        <button
                          type="button"
                          className="iso-cmp-btn"
                          data-testid="isolation-step-prev"
                          disabled={clampedStep === 0}
                          onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
                        >
                          Prev
                        </button>
                        <button
                          type="button"
                          className="iso-cmp-btn"
                          data-testid="isolation-step-next"
                          disabled={clampedStep >= maxStep}
                          onClick={() => setStepIndex((prev) => Math.min(maxStep, prev + 1))}
                        >
                          Next
                        </button>
                        {comparison.divergentFromStep !== null && (
                          <button
                            type="button"
                            className="iso-cmp-btn iso-cmp-btn-warn"
                            data-testid="isolation-step-conflict"
                            disabled={clampedStep === comparison.divergentFromStep}
                            onClick={() => setStepIndex(comparison.divergentFromStep ?? maxStep)}
                          >
                            Jump to conflict
                          </button>
                        )}
                        <button
                          type="button"
                          className="iso-cmp-btn"
                          data-testid="isolation-step-end"
                          disabled={clampedStep >= maxStep}
                          onClick={() => setStepIndex(maxStep)}
                        >
                          Final
                        </button>
                      </div>
                    </div>
                    <input
                      id={sliderId}
                      type="range"
                      className="iso-cmp-range"
                      data-testid="isolation-step-range"
                      min={0}
                      max={maxStep}
                      step={1}
                      value={clampedStep}
                      onChange={(event) => setStepIndex(Number(event.target.value))}
                    />
                  </div>

                  <div className="iso-cmp-modes">
                    <ModeSummaryCard
                      title="Snapshot Isolation"
                      run={comparison.snapshot}
                      step={snapStep}
                      testId="isolation-mode-snapshot"
                    />
                    <ModeSummaryCard
                      title="Serializable OCC"
                      run={comparison.serializable}
                      step={serStep}
                      testId="isolation-mode-serializable"
                    />
                  </div>

                  <FinalOutcomeStrip comparison={comparison} />

                  <SynchronizedTimeline
                    comparison={comparison}
                    currentStep={clampedStep}
                    onSelectStep={setStepIndex}
                  />
                </>
              )
            })()
          )}
        </div>
      )}
    </section>
  )
}
