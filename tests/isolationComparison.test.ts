import { describe, it, expect } from 'vitest'
import {
  buildWriteSkewOperations,
  runIsolationComparison,
  serializeIsolationComparison,
} from '../src/scenarios/isolationComparison.ts'
import type { IsolationComparisonExport } from '../src/scenarios/isolationComparison.ts'
import { latestVersion } from '../src/domain/version.ts'
import { verifyWalChecksum } from '../src/domain/wal.ts'

describe('Write Skew Isolation Comparison', () => {
  it('ISO-01 runs identical operations on fresh engines differing only in isolation level', () => {
    const comparison = runIsolationComparison('t1-first')
    const { snapshot, serializable, operations } = comparison

    expect(operations).toHaveLength(10)
    expect(snapshot.steps).toHaveLength(operations.length + 1)
    expect(serializable.steps).toHaveLength(operations.length + 1)
    expect(snapshot.engine).not.toBe(serializable.engine)

    expect(comparison.initialState).toEqual({
      'doctor/alice': 'on',
      'doctor/bob': 'on',
    })
    expect(snapshot.steps[0].constraint.onCallCount).toBe(2)
    expect(snapshot.steps[0].constraint.preserved).toBe(true)
    expect(serializable.steps[0].constraint.onCallCount).toBe(2)
    expect(serializable.steps[0].constraint.preserved).toBe(true)

    expect(snapshot.engine.transactions['tx-2']?.isolation).toBe('snapshot')
    expect(snapshot.engine.transactions['tx-3']?.isolation).toBe('snapshot')
    expect(serializable.engine.transactions['tx-2']?.isolation).toBe('serializable')
    expect(serializable.engine.transactions['tx-3']?.isolation).toBe('serializable')

    expect(snapshot.invariants).toEqual({ ok: true, issues: [] })
    expect(serializable.invariants).toEqual({ ok: true, issues: [] })
    expect(comparison.divergentFromStep).toBe(10)
  })

  it('ISO-02 t1-first: snapshot allows write skew, serializable aborts T2 with READ_CONFLICT', () => {
    const comparison = runIsolationComparison('t1-first')
    const { snapshot, serializable } = comparison

    expect(snapshot.steps[9].actor).toBe('T1')
    expect(snapshot.steps[9].ok).toBe(true)
    expect(snapshot.steps[10].actor).toBe('T2')
    expect(snapshot.steps[10].ok).toBe(true)
    expect(snapshot.conflicts).toHaveLength(0)
    expect(snapshot.metrics.readConflictCount).toBe(0)
    expect(snapshot.finalValues).toEqual({
      'doctor/alice': 'off',
      'doctor/bob': 'off',
    })
    expect(snapshot.finalConstraint.onCallCount).toBe(0)
    expect(snapshot.finalConstraint.preserved).toBe(false)
    expect(latestVersion(snapshot.engine.versionStore, 'doctor/alice')?.value).toBe('off')
    expect(latestVersion(snapshot.engine.versionStore, 'doctor/bob')?.value).toBe('off')

    expect(serializable.steps[9].actor).toBe('T1')
    expect(serializable.steps[9].ok).toBe(true)
    expect(serializable.steps[10].actor).toBe('T2')
    expect(serializable.steps[10].ok).toBe(false)
    expect(serializable.steps[10].error).toBe('READ_CONFLICT')

    expect(serializable.engine.transactions['tx-2']?.status).toBe('committed')
    expect(serializable.engine.transactions['tx-3']?.status).toBe('aborted')
    expect(serializable.engine.transactions['tx-3']?.abortReason).toBe('READ_CONFLICT')
    expect(serializable.metrics.readConflictCount).toBe(1)
    expect(serializable.conflicts).toHaveLength(1)
    expect(serializable.conflicts[0].actor).toBe('T2')
    expect(serializable.conflicts[0].txId).toBe('tx-3')
    expect(serializable.conflicts[0].reason).toBe('READ_CONFLICT')
    expect(serializable.conflicts[0].stepIndex).toBe(10)
    expect(serializable.conflicts[0].details.some((d) => d.includes('doctor/alice'))).toBe(true)

    expect(serializable.finalValues).toEqual({
      'doctor/alice': 'off',
      'doctor/bob': 'on',
    })
    expect(serializable.finalConstraint.onCallCount).toBe(1)
    expect(serializable.finalConstraint.preserved).toBe(true)
    expect(latestVersion(serializable.engine.versionStore, 'doctor/alice')?.value).toBe('off')
    expect(latestVersion(serializable.engine.versionStore, 'doctor/bob')?.value).toBe('on')
  })

  it('ISO-03 t2-first: snapshot allows write skew, serializable aborts T1 with READ_CONFLICT', () => {
    const comparison = runIsolationComparison('t2-first')
    const { snapshot, serializable } = comparison

    expect(snapshot.steps[9].actor).toBe('T2')
    expect(snapshot.steps[9].ok).toBe(true)
    expect(snapshot.steps[10].actor).toBe('T1')
    expect(snapshot.steps[10].ok).toBe(true)
    expect(snapshot.conflicts).toHaveLength(0)
    expect(snapshot.metrics.readConflictCount).toBe(0)
    expect(snapshot.finalValues).toEqual({
      'doctor/alice': 'off',
      'doctor/bob': 'off',
    })
    expect(snapshot.finalConstraint.onCallCount).toBe(0)
    expect(snapshot.finalConstraint.preserved).toBe(false)

    expect(serializable.steps[9].actor).toBe('T2')
    expect(serializable.steps[9].ok).toBe(true)
    expect(serializable.steps[10].actor).toBe('T1')
    expect(serializable.steps[10].ok).toBe(false)
    expect(serializable.steps[10].error).toBe('READ_CONFLICT')

    expect(serializable.engine.transactions['tx-3']?.status).toBe('committed')
    expect(serializable.engine.transactions['tx-2']?.status).toBe('aborted')
    expect(serializable.engine.transactions['tx-2']?.abortReason).toBe('READ_CONFLICT')
    expect(serializable.metrics.readConflictCount).toBe(1)
    expect(serializable.conflicts).toHaveLength(1)
    expect(serializable.conflicts[0].actor).toBe('T1')
    expect(serializable.conflicts[0].txId).toBe('tx-2')
    expect(serializable.conflicts[0].reason).toBe('READ_CONFLICT')
    expect(serializable.conflicts[0].stepIndex).toBe(10)
    expect(serializable.conflicts[0].details.some((d) => d.includes('doctor/bob'))).toBe(true)

    expect(serializable.finalValues).toEqual({
      'doctor/alice': 'on',
      'doctor/bob': 'off',
    })
    expect(serializable.finalConstraint.onCallCount).toBe(1)
    expect(serializable.finalConstraint.preserved).toBe(true)
    expect(latestVersion(serializable.engine.versionStore, 'doctor/alice')?.value).toBe('on')
    expect(latestVersion(serializable.engine.versionStore, 'doctor/bob')?.value).toBe('off')
  })

  it('ISO-04 is deterministic for each commit order and reflects real order differences', () => {
    const t1RunA = runIsolationComparison('t1-first')
    const t1RunB = runIsolationComparison('t1-first')
    expect(t1RunA.snapshot.storeHash).toBe(t1RunB.snapshot.storeHash)
    expect(t1RunA.snapshot.walHash).toBe(t1RunB.snapshot.walHash)
    expect(t1RunA.serializable.storeHash).toBe(t1RunB.serializable.storeHash)
    expect(t1RunA.serializable.walHash).toBe(t1RunB.serializable.walHash)
    expect(serializeIsolationComparison(t1RunA)).toBe(serializeIsolationComparison(t1RunB))

    const t2RunA = runIsolationComparison('t2-first')
    const t2RunB = runIsolationComparison('t2-first')
    expect(t2RunA.snapshot.storeHash).toBe(t2RunB.snapshot.storeHash)
    expect(t2RunA.snapshot.walHash).toBe(t2RunB.snapshot.walHash)
    expect(t2RunA.serializable.storeHash).toBe(t2RunB.serializable.storeHash)
    expect(t2RunA.serializable.walHash).toBe(t2RunB.serializable.walHash)
    expect(serializeIsolationComparison(t2RunA)).toBe(serializeIsolationComparison(t2RunB))

    expect(t1RunA.snapshot.walHash).not.toBe(t2RunA.snapshot.walHash)
    expect(t1RunA.serializable.walHash).not.toBe(t2RunA.serializable.walHash)
    expect(t1RunA.serializable.finalValues).not.toEqual(t2RunA.serializable.finalValues)
    expect(t1RunA.serializable.conflicts[0]?.actor).not.toBe(t2RunA.serializable.conflicts[0]?.actor)
  })

  it('ISO-05 serializes deterministic valid JSON backed by checksum-verified engine WAL', () => {
    const comparison = runIsolationComparison('t1-first')
    const raw = serializeIsolationComparison(comparison)
    const parsed = JSON.parse(raw) as IsolationComparisonExport

    expect(parsed.schemaVersion).toBe('1.0')
    expect(parsed.experiment).toBe('write-skew-isolation-comparison')
    expect(parsed.commitOrder).toBe('t1-first')
    expect(parsed.modes.snapshot.invariants.ok).toBe(true)
    expect(parsed.modes.serializable.invariants.ok).toBe(true)
    expect(parsed.modes.snapshot.finalConstraint.preserved).toBe(false)
    expect(parsed.modes.serializable.finalConstraint.preserved).toBe(true)
    expect(parsed.modes.serializable.conflicts[0]?.reason).toBe('READ_CONFLICT')

    const serWal = parsed.modes.serializable.wal
    expect(serWal.length).toBeGreaterThan(0)
    expect(serWal.every((record) => verifyWalChecksum(record))).toBe(true)
    const abortRecords = serWal.filter((record) => record.type === 'TX_ABORT')
    expect(abortRecords).toHaveLength(1)
  })

  it('ISO-06 keeps step snapshots monotonic, isolated, and consistent with buildWriteSkewOperations', () => {
    const opsA = buildWriteSkewOperations('t2-first')
    const opsB = buildWriteSkewOperations('t2-first')
    expect(opsA).toEqual(opsB)
    expect(opsA).not.toBe(opsB)

    for (const order of ['t1-first', 't2-first'] as const) {
      const comparison = runIsolationComparison(order)
      for (const run of [comparison.snapshot, comparison.serializable]) {
        for (let i = 0; i < run.steps.length; i++) {
          const step = run.steps[i]
          expect(step.stepIndex).toBe(i)
          if (i > 0) {
            expect(step.logicalClock).toBeGreaterThanOrEqual(run.steps[i - 1].logicalClock)
            expect(step.walLength).toBeGreaterThanOrEqual(run.steps[i - 1].walLength)
          }
          if (i < 9) {
            expect(step.committedState).toEqual({
              'doctor/alice': 'on',
              'doctor/bob': 'on',
            })
          }
          if (i < 10) {
            expect(step.constraint.preserved).toBe(true)
          }
        }
      }
    }
  })
})
