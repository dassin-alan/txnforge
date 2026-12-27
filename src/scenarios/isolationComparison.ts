import { createTxnForgeEngine } from '../engine/engine.ts'
import type { CommandResult, TxnForgeEngine } from '../engine/engine.ts'
import { beginTransaction } from '../engine/commands.ts'
import { readValue } from '../engine/reads.ts'
import { setValue } from '../engine/writes.ts'
import { commitTransaction } from '../engine/commit.ts'
import type { IsolationLevel } from '../domain/transaction.ts'
import { deepClone, latestVersion, sha256Hex, stableStringify } from '../domain/version.ts'
import type { WalRecord } from '../domain/wal.ts'
import { checkEngineInvariants } from '../validation/invariants.ts'
import type { InvariantReport } from '../validation/invariants.ts'
import { selectTxnForgeMetrics } from '../metrics/selectors.ts'
import type { TxnForgeMetrics } from '../metrics/selectors.ts'

export type CommitOrder = 't1-first' | 't2-first'
export type TxActor = 'T1' | 'T2'
export type DoctorKey = 'doctor/alice' | 'doctor/bob'

export const DOCTOR_KEYS: readonly [DoctorKey, DoctorKey] = ['doctor/alice', 'doctor/bob']
export const CONSTRAINT_RULE = 'At least one doctor must stay on call (alice === "on" || bob === "on").'

export interface DoctorOnCallState {
  readonly 'doctor/alice': string | null
  readonly 'doctor/bob': string | null
}

export interface DoctorCommitTsState {
  readonly 'doctor/alice': number | null
  readonly 'doctor/bob': number | null
}

export interface ConstraintCheck {
  readonly onCallCount: number
  readonly preserved: boolean
  readonly rule: string
}

export type WriteSkewOperation =
  | {
      readonly id: string
      readonly kind: 'begin'
      readonly actor: TxActor
      readonly commandId: string
    }
  | {
      readonly id: string
      readonly kind: 'read'
      readonly actor: TxActor
      readonly key: DoctorKey
    }
  | {
      readonly id: string
      readonly kind: 'set'
      readonly actor: TxActor
      readonly key: DoctorKey
      readonly value: 'off'
      readonly commandId: string
    }
  | {
      readonly id: string
      readonly kind: 'commit'
      readonly actor: TxActor
      readonly commandId: string
    }

export interface TransactionStepStatus {
  readonly txId: string | null
  readonly status: 'pending' | 'active' | 'committed' | 'aborted'
  readonly startTs: number | null
  readonly commitTs: number | null
  readonly abortReason: string | null
  readonly readKeys: readonly string[]
  readonly writeKeys: readonly string[]
}

export interface ConflictSummary {
  readonly actor: TxActor
  readonly txId: string
  readonly reason: string
  readonly stepIndex: number
  readonly details: readonly string[]
}

export interface IsolationStepRecord {
  readonly stepIndex: number
  readonly operationId: string
  readonly kind: 'setup' | WriteSkewOperation['kind']
  readonly actor: 'SETUP' | TxActor
  readonly key: DoctorKey | null
  readonly value: string | null
  readonly label: string
  readonly txId: string | null
  readonly ok: boolean
  readonly error: string | null
  readonly conflictDetails: readonly string[]
  readonly outcome: string
  readonly logicalClock: number
  readonly walLength: number
  readonly committedState: DoctorOnCallState
  readonly committedVersions: DoctorCommitTsState
  readonly txStatuses: {
    readonly T1: TransactionStepStatus
    readonly T2: TransactionStepStatus
  }
  readonly constraint: ConstraintCheck
}

export interface IsolationModeRun {
  readonly isolation: IsolationLevel
  readonly commitOrder: CommitOrder
  readonly steps: readonly IsolationStepRecord[]
  readonly conflicts: readonly ConflictSummary[]
  readonly finalValues: DoctorOnCallState
  readonly finalCommitTs: DoctorCommitTsState
  readonly finalConstraint: ConstraintCheck
  readonly metrics: TxnForgeMetrics
  readonly invariants: InvariantReport
  readonly storeHash: string
  readonly walHash: string
  readonly engine: TxnForgeEngine
}

export interface IsolationComparisonResult {
  readonly schemaVersion: '1.0'
  readonly experiment: 'write-skew-isolation-comparison'
  readonly commitOrder: CommitOrder
  readonly commitOrderLabel: string
  readonly keys: readonly [DoctorKey, DoctorKey]
  readonly initialState: DoctorOnCallState
  readonly constraintRule: string
  readonly operations: readonly WriteSkewOperation[]
  readonly snapshot: IsolationModeRun
  readonly serializable: IsolationModeRun
  readonly divergentFromStep: number | null
}

export interface IsolationModeExport {
  readonly isolation: IsolationLevel
  readonly finalValues: DoctorOnCallState
  readonly finalCommitTs: DoctorCommitTsState
  readonly finalConstraint: ConstraintCheck
  readonly conflicts: readonly ConflictSummary[]
  readonly metrics: TxnForgeMetrics
  readonly invariants: InvariantReport
  readonly storeHash: string
  readonly walHash: string
  readonly wal: readonly WalRecord[]
  readonly steps: readonly IsolationStepRecord[]
}

export interface IsolationComparisonExport {
  readonly schemaVersion: '1.0'
  readonly experiment: 'write-skew-isolation-comparison'
  readonly commitOrder: CommitOrder
  readonly commitOrderLabel: string
  readonly keys: readonly [DoctorKey, DoctorKey]
  readonly initialState: DoctorOnCallState
  readonly constraintRule: string
  readonly divergentFromStep: number | null
  readonly operations: readonly WriteSkewOperation[]
  readonly modes: {
    readonly snapshot: IsolationModeExport
    readonly serializable: IsolationModeExport
  }
}

export function getCommitOrderLabel(commitOrder: CommitOrder): string {
  return commitOrder === 't1-first' ? 'T1 commits first' : 'T2 commits first'
}

export function buildWriteSkewOperations(commitOrder: CommitOrder): WriteSkewOperation[] {
  const firstCommitActor: TxActor = commitOrder === 't1-first' ? 'T1' : 'T2'
  const secondCommitActor: TxActor = commitOrder === 't1-first' ? 'T2' : 'T1'

  return [
    { id: 'op-1', kind: 'begin', actor: 'T1', commandId: 'iso-cmp-begin-t1' },
    { id: 'op-2', kind: 'begin', actor: 'T2', commandId: 'iso-cmp-begin-t2' },
    { id: 'op-3', kind: 'read', actor: 'T1', key: 'doctor/alice' },
    { id: 'op-4', kind: 'read', actor: 'T1', key: 'doctor/bob' },
    { id: 'op-5', kind: 'read', actor: 'T2', key: 'doctor/alice' },
    { id: 'op-6', kind: 'read', actor: 'T2', key: 'doctor/bob' },
    { id: 'op-7', kind: 'set', actor: 'T1', key: 'doctor/alice', value: 'off', commandId: 'iso-cmp-set-t1-alice' },
    { id: 'op-8', kind: 'set', actor: 'T2', key: 'doctor/bob', value: 'off', commandId: 'iso-cmp-set-t2-bob' },
    { id: 'op-9', kind: 'commit', actor: firstCommitActor, commandId: `iso-cmp-commit-${firstCommitActor.toLowerCase()}` },
    { id: 'op-10', kind: 'commit', actor: secondCommitActor, commandId: `iso-cmp-commit-${secondCommitActor.toLowerCase()}` },
  ]
}

export function formatOperationLabel(op: WriteSkewOperation): string {
  switch (op.kind) {
    case 'begin':
      return `${op.actor}.begin()`
    case 'read':
      return `${op.actor}.read("${op.key}")`
    case 'set':
      return `${op.actor}.set("${op.key}", "${op.value}")`
    case 'commit':
      return `${op.actor}.commit()`
  }
}

function readCommittedState(engine: TxnForgeEngine): DoctorOnCallState {
  return {
    'doctor/alice': latestVersion(engine.versionStore, 'doctor/alice')?.value ?? null,
    'doctor/bob': latestVersion(engine.versionStore, 'doctor/bob')?.value ?? null,
  }
}

function readCommittedVersions(engine: TxnForgeEngine): DoctorCommitTsState {
  return {
    'doctor/alice': latestVersion(engine.versionStore, 'doctor/alice')?.commitTs ?? null,
    'doctor/bob': latestVersion(engine.versionStore, 'doctor/bob')?.commitTs ?? null,
  }
}

function evaluateConstraint(state: DoctorOnCallState): ConstraintCheck {
  const onCallCount =
    (state['doctor/alice'] === 'on' ? 1 : 0) +
    (state['doctor/bob'] === 'on' ? 1 : 0)
  return {
    onCallCount,
    preserved: onCallCount >= 1,
    rule: CONSTRAINT_RULE,
  }
}

function snapshotTxStatus(engine: TxnForgeEngine, txId: string | null): TransactionStepStatus {
  if (txId === null) {
    return {
      txId: null,
      status: 'pending',
      startTs: null,
      commitTs: null,
      abortReason: null,
      readKeys: [],
      writeKeys: [],
    }
  }
  const tx = engine.transactions[txId]
  if (!tx) {
    return {
      txId,
      status: 'pending',
      startTs: null,
      commitTs: null,
      abortReason: null,
      readKeys: [],
      writeKeys: [],
    }
  }
  return {
    txId: tx.id,
    status: tx.status,
    startTs: tx.startTs,
    commitTs: tx.commitTs,
    abortReason: tx.abortReason,
    readKeys: Object.keys(tx.readSet).sort(),
    writeKeys: Object.keys(tx.writeSet).sort(),
  }
}

function extractConflictDetails(data: unknown): string[] {
  if (typeof data !== 'object' || data === null || !('details' in data)) return []
  const details = (data as { details: unknown }).details
  if (!Array.isArray(details)) return []
  return details.filter((item): item is string => typeof item === 'string')
}

function runSetup(engine: TxnForgeEngine): IsolationStepRecord {
  const beginResult = beginTransaction(engine, 'snapshot', 'iso-cmp-setup-begin')
  if (!beginResult.ok) {
    throw new Error(`Setup begin failed: ${beginResult.error}`)
  }
  const setupTxId = beginResult.data.txId

  const setAlice: CommandResult<{ txId: string; key: string }> = setValue(
    engine,
    setupTxId,
    'doctor/alice',
    'on',
    'iso-cmp-setup-alice',
  )
  if (!setAlice.ok) {
    throw new Error(`Setup alice write failed: ${setAlice.error}`)
  }

  const setBob: CommandResult<{ txId: string; key: string }> = setValue(
    engine,
    setupTxId,
    'doctor/bob',
    'on',
    'iso-cmp-setup-bob',
  )
  if (!setBob.ok) {
    throw new Error(`Setup bob write failed: ${setBob.error}`)
  }

  const commitResult = commitTransaction(engine, setupTxId, 'iso-cmp-setup-commit')
  if (!commitResult.ok) {
    throw new Error(`Setup commit failed: ${commitResult.error}`)
  }

  const committedState = readCommittedState(engine)
  return {
    stepIndex: 0,
    operationId: 'setup',
    kind: 'setup',
    actor: 'SETUP',
    key: null,
    value: null,
    label: 'Setup: alice="on", bob="on" (committed)',
    txId: setupTxId,
    ok: true,
    error: null,
    conflictDetails: [],
    outcome: `committed @${commitResult.data.commitTs}`,
    logicalClock: engine.logicalClock,
    walLength: engine.wal.length,
    committedState,
    committedVersions: readCommittedVersions(engine),
    txStatuses: {
      T1: snapshotTxStatus(engine, null),
      T2: snapshotTxStatus(engine, null),
    },
    constraint: evaluateConstraint(committedState),
  }
}

function executeWriteSkewMode(
  isolation: IsolationLevel,
  commitOrder: CommitOrder,
  operations: readonly WriteSkewOperation[],
): IsolationModeRun {
  const engine = createTxnForgeEngine()
  const steps: IsolationStepRecord[] = [runSetup(engine)]
  const conflicts: ConflictSummary[] = []
  const actorTxIds: Record<TxActor, string | null> = { T1: null, T2: null }

  operations.forEach((op, idx) => {
    const stepIndex = idx + 1
    let ok = false
    let error: string | null = null
    let conflictDetails: string[] = []
    let outcome = ''
    let stepTxId: string | null = actorTxIds[op.actor]

    switch (op.kind) {
      case 'begin': {
        const result = beginTransaction(engine, isolation, op.commandId)
        ok = result.ok
        if (result.ok) {
          actorTxIds[op.actor] = result.data.txId
          stepTxId = result.data.txId
          outcome = `${result.data.txId} started (startTs=${result.data.startTs})`
        } else {
          error = result.error
          outcome = `error: ${result.error}`
        }
        break
      }
      case 'read': {
        if (stepTxId === null) {
          throw new Error(`Cannot read for ${op.actor} before begin at ${op.id}`)
        }
        const result = readValue(engine, stepTxId, op.key)
        ok = result.ok
        if (result.ok) {
          const formatted = result.data.value === null ? 'null' : `"${result.data.value}"`
          outcome = `read ${formatted}`
        } else {
          error = result.error
          outcome = `error: ${result.error}`
        }
        break
      }
      case 'set': {
        if (stepTxId === null) {
          throw new Error(`Cannot write for ${op.actor} before begin at ${op.id}`)
        }
        const result = setValue(engine, stepTxId, op.key, op.value, op.commandId)
        ok = result.ok
        if (result.ok) {
          outcome = `buffered "${op.value}"`
        } else {
          error = result.error
          outcome = `error: ${result.error}`
        }
        break
      }
      case 'commit': {
        if (stepTxId === null) {
          throw new Error(`Cannot commit for ${op.actor} before begin at ${op.id}`)
        }
        const result = commitTransaction(engine, stepTxId, op.commandId)
        ok = result.ok
        if (result.ok) {
          outcome = `committed @${result.data.commitTs}`
        } else {
          error = result.error
          conflictDetails = extractConflictDetails(result.data)
          outcome = `aborted · ${result.error}`
          conflicts.push({
            actor: op.actor,
            txId: stepTxId,
            reason: result.error,
            stepIndex,
            details: conflictDetails,
          })
        }
        break
      }
    }

    const committedState = readCommittedState(engine)
    steps.push({
      stepIndex,
      operationId: op.id,
      kind: op.kind,
      actor: op.actor,
      key: op.kind === 'read' || op.kind === 'set' ? op.key : null,
      value: op.kind === 'set' ? op.value : null,
      label: formatOperationLabel(op),
      txId: stepTxId,
      ok,
      error,
      conflictDetails,
      outcome,
      logicalClock: engine.logicalClock,
      walLength: engine.wal.length,
      committedState,
      committedVersions: readCommittedVersions(engine),
      txStatuses: {
        T1: snapshotTxStatus(engine, actorTxIds.T1),
        T2: snapshotTxStatus(engine, actorTxIds.T2),
      },
      constraint: evaluateConstraint(committedState),
    })
  })

  const finalValues = readCommittedState(engine)
  const finalCommitTs = readCommittedVersions(engine)
  const finalConstraint = evaluateConstraint(finalValues)
  const metrics = selectTxnForgeMetrics(engine)
  const invariants = checkEngineInvariants(engine)
  const storeHash = sha256Hex(stableStringify(engine.versionStore))
  const walHash = sha256Hex(stableStringify(engine.wal))

  return {
    isolation,
    commitOrder,
    steps,
    conflicts,
    finalValues,
    finalCommitTs,
    finalConstraint,
    metrics,
    invariants,
    storeHash,
    walHash,
    engine,
  }
}

function findDivergentStep(
  snapshotSteps: readonly IsolationStepRecord[],
  serializableSteps: readonly IsolationStepRecord[],
): number | null {
  const length = Math.min(snapshotSteps.length, serializableSteps.length)
  for (let i = 0; i < length; i++) {
    const a = snapshotSteps[i]
    const b = serializableSteps[i]
    if (
      a.ok !== b.ok ||
      a.error !== b.error ||
      a.committedState['doctor/alice'] !== b.committedState['doctor/alice'] ||
      a.committedState['doctor/bob'] !== b.committedState['doctor/bob'] ||
      a.txStatuses.T1.status !== b.txStatuses.T1.status ||
      a.txStatuses.T2.status !== b.txStatuses.T2.status
    ) {
      return i
    }
  }
  return null
}

export function runIsolationComparison(commitOrder: CommitOrder): IsolationComparisonResult {
  const operations = buildWriteSkewOperations(commitOrder)
  const snapshot = executeWriteSkewMode('snapshot', commitOrder, operations)
  const serializable = executeWriteSkewMode('serializable', commitOrder, operations)

  return {
    schemaVersion: '1.0',
    experiment: 'write-skew-isolation-comparison',
    commitOrder,
    commitOrderLabel: getCommitOrderLabel(commitOrder),
    keys: DOCTOR_KEYS,
    initialState: snapshot.steps[0].committedState,
    constraintRule: CONSTRAINT_RULE,
    operations,
    snapshot,
    serializable,
    divergentFromStep: findDivergentStep(snapshot.steps, serializable.steps),
  }
}

function buildModeExport(run: IsolationModeRun): IsolationModeExport {
  return {
    isolation: run.isolation,
    finalValues: run.finalValues,
    finalCommitTs: run.finalCommitTs,
    finalConstraint: run.finalConstraint,
    conflicts: run.conflicts,
    metrics: run.metrics,
    invariants: run.invariants,
    storeHash: run.storeHash,
    walHash: run.walHash,
    wal: deepClone(run.engine.wal),
    steps: run.steps,
  }
}

export function buildIsolationComparisonExport(
  comparison: IsolationComparisonResult,
): IsolationComparisonExport {
  return {
    schemaVersion: comparison.schemaVersion,
    experiment: comparison.experiment,
    commitOrder: comparison.commitOrder,
    commitOrderLabel: comparison.commitOrderLabel,
    keys: comparison.keys,
    initialState: comparison.initialState,
    constraintRule: comparison.constraintRule,
    divergentFromStep: comparison.divergentFromStep,
    operations: comparison.operations,
    modes: {
      snapshot: buildModeExport(comparison.snapshot),
      serializable: buildModeExport(comparison.serializable),
    },
  }
}

export function serializeIsolationComparison(comparison: IsolationComparisonResult): string {
  return JSON.stringify(buildIsolationComparisonExport(comparison), null, 2)
}
