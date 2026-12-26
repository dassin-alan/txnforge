import type { TxnForgeEngine } from '../engine/engine.ts'
import { createTxnForgeEngine } from '../engine/engine.ts'
import { beginTransaction } from '../engine/commands.ts'
import { readValue, scanPrefix } from '../engine/reads.ts'
import { setValue, deleteValue } from '../engine/writes.ts'
import { commitTransaction, abortTransaction } from '../engine/commit.ts'
import { vacuumVersions } from '../persistence/vacuum.ts'
import { crashEngine, restoreEngine } from '../persistence/recovery.ts'
import type { DurableState } from '../persistence/recovery.ts'
import { importTxnForgeFile, exportTxnForgeFile } from '../persistence/transfer.ts'
import { latestVersion } from '../domain/version.ts'
import type { CommandResult } from '../engine/engine.ts'

export interface ScenarioOutcome {
  id: number
  name: string
  pass: boolean
  summary: string
  steps: string[]
  actual: string[]
  engine: TxnForgeEngine
}

export interface ScenarioDefinition {
  id: number
  name: string
  run: () => ScenarioOutcome
}

function okDetail(r: CommandResult<{ txId: string; commitTs: number }>): string {
  if (r.ok) return `commit ok: ${r.data.txId} @${r.data.commitTs}`
  return `commit failed: ${r.error}`
}

function begin(engine: TxnForgeEngine, isolation: 'snapshot' | 'serializable', commandId: string): string {
  const r = beginTransaction(engine, isolation, commandId)
  if (!r.ok) throw new Error(`begin failed: ${r.error}`)
  return r.data.txId
}

function scenario1(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const setup = begin(engine, 'snapshot', 's1-begin-0')
  setValue(engine, setup, 'x', 'A', 's1-set-0')
  commitTransaction(engine, setup, 's1-commit-0')
  const t1 = begin(engine, 'snapshot', 's1-begin-1')
  const first = readValue(engine, t1, 'x')
  actual.push(`T1 first read x = ${first.ok ? first.data.value : 'ERR'}`)
  const t2 = begin(engine, 'snapshot', 's1-begin-2')
  setValue(engine, t2, 'x', 'B', 's1-set-2')
  commitTransaction(engine, t2, 's1-commit-2')
  const second = readValue(engine, t1, 'x')
  actual.push(`T1 second read x = ${second.ok ? second.data.value : 'ERR'}`)
  const pass = first.ok && first.data.value === 'A' && second.ok && second.data.value === 'A'
  steps.push('x = A committed; T1 begins and reads x = A')
  steps.push('T2 commits x = B concurrently')
  steps.push('T1 reads x again and must still see A')
  return { id: 1, name: 'Repeatable Read', pass, summary: pass ? 'T1 saw A before and after concurrent commit' : 'repeatable read violated', steps, actual, engine }
}

function scenario2(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const setup = begin(engine, 'snapshot', 's2-begin-0')
  setValue(engine, setup, 'x', '0', 's2-set-0')
  commitTransaction(engine, setup, 's2-commit-0')
  const t1 = begin(engine, 'snapshot', 's2-begin-1')
  const t2 = begin(engine, 'snapshot', 's2-begin-2')
  readValue(engine, t1, 'x')
  readValue(engine, t2, 'x')
  setValue(engine, t1, 'x', '1', 's2-set-1')
  setValue(engine, t2, 'x', '2', 's2-set-2')
  const c1 = commitTransaction(engine, t1, 's2-commit-1')
  const c2 = commitTransaction(engine, t2, 's2-commit-2')
  actual.push(okDetail(c1))
  actual.push(okDetail(c2))
  const latest = latestVersion(engine.versionStore, 'x')
  const pass = c1.ok && !c2.ok && c2.error === 'WRITE_CONFLICT' && latest?.value === '1'
  steps.push('x = 0; T1 and T2 both read x then write x = 1 and x = 2')
  steps.push('first committer wins; second must get WRITE_CONFLICT')
  return { id: 2, name: 'Lost Update', pass, summary: pass ? 'one commit, one WRITE_CONFLICT' : 'lost update not prevented', steps, actual, engine }
}

function scenario3(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const setup = begin(engine, 'snapshot', 's3-begin-0')
  setValue(engine, setup, 'doctor/alice', 'on', 's3-set-a0')
  setValue(engine, setup, 'doctor/bob', 'on', 's3-set-b0')
  commitTransaction(engine, setup, 's3-commit-0')
  const t1 = begin(engine, 'snapshot', 's3-begin-1')
  const t2 = begin(engine, 'snapshot', 's3-begin-2')
  readValue(engine, t1, 'doctor/alice')
  readValue(engine, t1, 'doctor/bob')
  readValue(engine, t2, 'doctor/alice')
  readValue(engine, t2, 'doctor/bob')
  setValue(engine, t1, 'doctor/alice', 'off', 's3-set-1')
  setValue(engine, t2, 'doctor/bob', 'off', 's3-set-2')
  const c1 = commitTransaction(engine, t1, 's3-commit-1')
  const c2 = commitTransaction(engine, t2, 's3-commit-2')
  actual.push(okDetail(c1))
  actual.push(okDetail(c2))
  const alice = latestVersion(engine.versionStore, 'doctor/alice')
  const bob = latestVersion(engine.versionStore, 'doctor/bob')
  actual.push(`alice=${alice?.value} bob=${bob?.value}`)
  const pass = c1.ok && c2.ok && alice?.value === 'off' && bob?.value === 'off'
  steps.push('two doctors on; T1 sets alice=off, T2 sets bob=off (SI)')
  steps.push('snapshot isolation allows both commits (write skew)')
  return { id: 3, name: 'Write Skew (Snapshot Isolation)', pass, summary: pass ? 'both committed, off/off demonstrates SI write skew' : 'unexpected', steps, actual, engine }
}

function scenario4(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const setup = begin(engine, 'snapshot', 's4-begin-0')
  setValue(engine, setup, 'doctor/alice', 'on', 's4-set-a0')
  setValue(engine, setup, 'doctor/bob', 'on', 's4-set-b0')
  commitTransaction(engine, setup, 's4-commit-0')
  const t1 = begin(engine, 'serializable', 's4-begin-1')
  const t2 = begin(engine, 'serializable', 's4-begin-2')
  readValue(engine, t1, 'doctor/alice')
  readValue(engine, t1, 'doctor/bob')
  readValue(engine, t2, 'doctor/alice')
  readValue(engine, t2, 'doctor/bob')
  setValue(engine, t1, 'doctor/alice', 'off', 's4-set-1')
  setValue(engine, t2, 'doctor/bob', 'off', 's4-set-2')
  const c1 = commitTransaction(engine, t1, 's4-commit-1')
  const c2 = commitTransaction(engine, t2, 's4-commit-2')
  actual.push(okDetail(c1))
  actual.push(okDetail(c2))
  const alice = latestVersion(engine.versionStore, 'doctor/alice')
  const bob = latestVersion(engine.versionStore, 'doctor/bob')
  actual.push(`alice=${alice?.value} bob=${bob?.value}`)
  const conflicts = [c1, c2].filter((c) => !c.ok)
  const pass = c1.ok && !c2.ok && c2.error === 'READ_CONFLICT' && conflicts.length >= 1 && !(alice?.value === 'off' && bob?.value === 'off')
  steps.push('two doctors on; T1 sets alice=off, T2 sets bob=off (serializable)')
  steps.push('at least one transaction must abort with READ_CONFLICT')
  return { id: 4, name: 'Write Skew (Serializable)', pass, summary: pass ? 'READ_CONFLICT prevented off/off' : 'write skew not prevented', steps, actual, engine }
}

function scenario5(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const setup = begin(engine, 'snapshot', 's5-begin-0')
  setValue(engine, setup, 'order/1', 'v1', 's5-set-0')
  commitTransaction(engine, setup, 's5-commit-0')
  const t1 = begin(engine, 'serializable', 's5-begin-1')
  const scan = scanPrefix(engine, t1, 'order/')
  actual.push(`T1 scan = ${scan.ok ? scan.data.map((e) => e.key).join(',') : 'ERR'}`)
  const t2 = begin(engine, 'snapshot', 's5-begin-2')
  setValue(engine, t2, 'order/2', 'v2', 's5-set-2')
  commitTransaction(engine, t2, 's5-commit-2')
  const c1 = commitTransaction(engine, t1, 's5-commit-1')
  actual.push(okDetail(c1))
  const pass = !c1.ok && c1.error === 'PHANTOM_CONFLICT'
  steps.push('T1 serializable scans order/ seeing order/1')
  steps.push('T2 inserts order/2 and commits')
  steps.push('T1 commit must fail with PHANTOM_CONFLICT')
  return { id: 5, name: 'Phantom Detection', pass, summary: pass ? 'PHANTOM_CONFLICT detected' : 'phantom not detected', steps, actual, engine }
}

function scenario6(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const t1 = begin(engine, 'snapshot', 's6-begin-1')
  setValue(engine, t1, 'a', '1', 's6-set-1')
  const r1 = readValue(engine, t1, 'a')
  deleteValue(engine, t1, 'a', 's6-del-1')
  const r2 = readValue(engine, t1, 'a')
  const c1 = commitTransaction(engine, t1, 's6-commit-1')
  actual.push(`read after set = ${r1.ok ? r1.data.value : 'ERR'}`)
  actual.push(`read after delete = ${r2.ok && r2.data.value === null ? 'absent' : 'ERR'}`)
  const latest = latestVersion(engine.versionStore, 'a')
  const pass = r1.ok && r1.data.value === '1' && r2.ok && r2.data.value === null && c1.ok && latest?.deleted === true
  steps.push('T: set a=1, get a (must be 1), delete a, get a (must be absent)')
  steps.push('after commit a must not exist (tombstone)')
  return { id: 6, name: 'Read Your Writes', pass, summary: pass ? 'read-your-writes and read-your-delete correct' : 'RYW violated', steps, actual, engine }
}

function scenario7(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const t1 = begin(engine, 'snapshot', 's7-begin-1')
  setValue(engine, t1, 'a', '1', 's7-set-a')
  setValue(engine, t1, 'b', '2', 's7-set-b')
  const crash = crashEngine(engine, 's7-crash')
  const durableState = crash.ok ? crash.data.durableState : null
  const restore = durableState ? restoreEngine(durableState, 's7-restore') : null
  const restored = restore ? restore.engine : engine
  actual.push(`WAL records at crash: ${engine.wal.length}`)
  actual.push(`recovery source: ${restore?.result.ok ? restore.result.data.recoverySource : 'n/a'}`)
  actual.push(`a after recovery = ${restored.versionStore['a'] ? 'PRESENT' : 'absent'}`)
  actual.push(`b after recovery = ${restored.versionStore['b'] ? 'PRESENT' : 'absent'}`)
  const pass = crash.ok && restore !== null && !restored.versionStore['a'] && !restored.versionStore['b']
  steps.push('T1 writes a and b (TX_WRITE in WAL) without TX_COMMIT')
  steps.push('crash; recovery must not apply uncommitted writes')
  return { id: 7, name: 'Crash Before Commit', pass, summary: pass ? 'uncommitted writes discarded' : 'uncommitted data leaked', steps, actual, engine: restore ? restored : engine }
}

function buildWorkload(engine: TxnForgeEngine, transactions: number, writesPerTx: number, prefix: string): void {
  for (let i = 1; i <= transactions; i++) {
    const txId = begin(engine, 'snapshot', `${prefix}-begin-${i}`)
    for (let j = 1; j <= writesPerTx; j++) {
      setValue(engine, txId, `bulk/${i}-${j}`, `v${i}-${j}`, `${prefix}-set-${i}-${j}`)
    }
    commitTransaction(engine, txId, `${prefix}-commit-${i}`)
  }
}

function scenario8(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  buildWorkload(engine, 20, 4, 's8')
  const beforeKeys = new Set(Object.keys(engine.versionStore))
  actual.push(`WAL records: ${engine.wal.length}`)
  actual.push(`snapshots: ${engine.snapshots.length}`)
  const crash = crashEngine(engine, 's8-crash')
  if (!crash.ok) throw new Error('crash failed')
  const latestSnapshot = crash.data.durableState.snapshots[crash.data.durableState.snapshots.length - 1]
  const tail = crash.data.durableState.wal.filter((r) => r.sequence > latestSnapshot.walSequence)
  const trimmed: DurableState = {
    snapshots: [latestSnapshot],
    wal: tail,
    settings: crash.data.durableState.settings,
  }
  const restore = restoreEngine(trimmed, 's8-restore')
  const restored = restore.engine
  const afterKeys = new Set(Object.keys(restored.versionStore))
  const sameKeys = beforeKeys.size === afterKeys.size && [...beforeKeys].every((k) => afterKeys.has(k))
  const latestBefore = Object.entries(engine.versionStore).map(([k, vs]) => [k, vs[vs.length - 1].value] as const)
  const valuesMatch = latestBefore.every(([k, v]) => restored.versionStore[k] && restored.versionStore[k][restored.versionStore[k].length - 1].value === v)
  actual.push(`recovery source: ${restore.result.ok ? restore.result.data.recoverySource : 'n/a'}`)
  actual.push(`base walSequence: ${restore.result.ok ? restore.result.data.baseWalSequence : 'n/a'}`)
  actual.push(`keys before=${beforeKeys.size} after=${afterKeys.size}`)
  const pass = restore.result.ok && restore.result.data.recoverySource === 'snapshot' && sameKeys && valuesMatch
  steps.push('build 20 txs x 4 writes (>80 WAL records, auto checkpoints)')
  steps.push('crash; keep ONLY latest snapshot + WAL tail (prefix deleted)')
  steps.push('recovery must restore exact visible state from snapshot base')
  return { id: 8, name: 'Snapshot + Tail Recovery', pass, summary: pass ? 'real snapshot-based recovery works' : 'snapshot recovery failed', steps, actual, engine: restored }
}

function scenario9(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  buildWorkload(engine, 20, 4, 's9')
  const crash = crashEngine(engine, 's9-crash')
  if (!crash.ok) throw new Error('crash failed')
  const snapshots = crash.data.durableState.snapshots
  const newest = snapshots[snapshots.length - 1]
  newest.checksum = 'f'.repeat(64)
  const restore = restoreEngine(crash.data.durableState, 's9-restore')
  const restored = restore.engine
  const beforeKeys = new Set(Object.keys(engine.versionStore))
  const afterKeys = new Set(Object.keys(restored.versionStore))
  const sameKeys = beforeKeys.size === afterKeys.size && [...beforeKeys].every((k) => afterKeys.has(k))
  actual.push(`snapshots: ${snapshots.length}`)
  actual.push(`recovery source: ${restore.result.ok ? restore.result.data.recoverySource : 'n/a'}`)
  actual.push(`base snapshot index: ${restore.result.ok ? restore.result.data.baseSnapshotIndex : 'n/a'}`)
  const pass = restore.result.ok && restore.result.data.recoverySource === 'snapshot' && restore.result.data.baseSnapshotIndex === snapshots.length - 2 && sameKeys
  steps.push('build workload with 2+ snapshots, corrupt the NEWEST snapshot')
  steps.push('recovery must fall back to previous valid snapshot + tail')
  return { id: 9, name: 'Corrupt Latest Snapshot Fallback', pass, summary: pass ? 'fell back to previous valid snapshot' : 'fallback failed', steps, actual, engine: restored }
}

function scenario10(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  for (let i = 1; i <= 3; i++) {
    const txId = begin(engine, 'snapshot', `s10-begin-${i}`)
    setValue(engine, txId, 'x', `v${i}`, `s10-set-${i}`)
    commitTransaction(engine, txId, `s10-commit-${i}`)
  }
  const oldReader = begin(engine, 'snapshot', 's10-begin-old')
  const oldRead = readValue(engine, oldReader, 'x')
  for (let i = 4; i <= 6; i++) {
    const txId = begin(engine, 'snapshot', `s10-begin-${i}`)
    setValue(engine, txId, 'x', `v${i}`, `s10-set-${i}`)
    commitTransaction(engine, txId, `s10-commit-${i}`)
  }
  const vacuum1 = vacuumVersions(engine, 's10-vacuum-1')
  const oldReadAfter = readValue(engine, oldReader, 'x')
  actual.push(`old reader value before vacuum: ${oldRead.ok ? oldRead.data.value : 'ERR'}`)
  actual.push(`vacuum1 reclaimed: ${vacuum1.ok ? vacuum1.data.versionsReclaimed : 'ERR'}`)
  actual.push(`old reader value after vacuum: ${oldReadAfter.ok ? oldReadAfter.data.value : 'ERR'}`)
  abortTransaction(engine, oldReader, 's10-abort-old')
  const vacuum2 = vacuumVersions(engine, 's10-vacuum-2')
  actual.push(`vacuum2 reclaimed: ${vacuum2.ok ? vacuum2.data.versionsReclaimed : 'ERR'}`)
  const history = engine.versionStore['x'] ?? []
  actual.push(`versions remaining: ${history.length}`)
  const pass =
    vacuum1.ok &&
    vacuum1.data.versionsReclaimed > 0 &&
    oldReadAfter.ok &&
    oldReadAfter.data.value === 'v3' &&
    vacuum2.ok &&
    vacuum2.data.versionsReclaimed > 0 &&
    history.length === 1
  steps.push('x has v1,v2,v3; old reader begins @3; x gets v4,v5,v6')
  steps.push('vacuum must keep v3 (old reader snapshot) and reclaim older versions')
  steps.push('after old reader finishes, second vacuum reclaims further')
  return { id: 10, name: 'Vacuum Safety (Old Reader)', pass, summary: pass ? 'old snapshot still readable after vacuum' : 'vacuum broke old reader', steps, actual, engine }
}

function scenario11(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const txId = begin(engine, 'snapshot', 's11-begin-1')
  setValue(engine, txId, 'x', '1', 's11-set-1')
  const first = commitTransaction(engine, txId, 'commit-X')
  actual.push(`first commit: ${okDetail(first)}`)
  const crash = crashEngine(engine, 's11-crash')
  const restore = restoreEngine(crash.ok ? crash.data.durableState : { snapshots: [], wal: [], settings: { autoCheckpoint: true } }, 's11-restore')
  const restored = restore.engine
  const beforeVersions = restored.versionStore['x'] ? restored.versionStore['x'].length : 0
  const beforeClock = restored.logicalClock
  const again = commitTransaction(restored, txId, 'commit-X')
  const afterVersions = restored.versionStore['x'] ? restored.versionStore['x'].length : 0
  const afterClock = restored.logicalClock
  actual.push(`replay of commit-X: ${okDetail(again)}`)
  actual.push(`versions before=${beforeVersions} after=${afterVersions}; clock before=${beforeClock} after=${afterClock}`)
  const pass =
    again.ok &&
    first.ok &&
    again.data.commitTs === first.data.commitTs &&
    beforeVersions === afterVersions &&
    beforeClock === afterClock
  steps.push('commit with commandId=commit-X succeeds')
  steps.push('crash + restore; resending commit-X must return the original result')
  return { id: 11, name: 'Idempotency After Recovery', pass, summary: pass ? 'recovered command idempotency holds' : 'duplicate commit after recovery applied', steps, actual, engine: restored }
}

function scenario12(): ScenarioOutcome {
  const engine = createTxnForgeEngine()
  const steps: string[] = []
  const actual: string[] = []
  const txId = begin(engine, 'snapshot', 's12-begin-1')
  setValue(engine, txId, 'important', 'value', 's12-set-1')
  commitTransaction(engine, txId, 's12-commit-1')
  const exported = exportTxnForgeFile(engine)
  const corrupted = exportTxnForgeFile(engine)
  corrupted.wal[0].checksum = 'deadbeef'.repeat(8)
  const badImport = importTxnForgeFile(corrupted, 's12-import-bad')
  const intactAfterBad = latestVersion(engine.versionStore, 'important')?.value === 'value'
  const goodImport = importTxnForgeFile(exported, 's12-import-good')
  const intactAfterGood = goodImport.ok && latestVersion(goodImport.engine.versionStore, 'important')?.value === 'value'
  actual.push(`bad import: ${badImport.ok ? 'ACCEPTED (BUG)' : `rejected with ${badImport.errors.length} errors`}`)
  actual.push(`live engine intact after bad import: ${intactAfterBad}`)
  actual.push(`good import: ${goodImport.ok ? 'accepted' : 'rejected'}`)
  const pass = !badImport.ok && intactAfterBad && goodImport.ok && intactAfterGood
  steps.push('live engine holds important=value')
  steps.push('import a file with corrupted WAL checksum must fail atomically')
  steps.push('valid export must import successfully')
  return { id: 12, name: 'Transactional Import', pass, summary: pass ? 'import is transactional' : 'import mutated or rejected valid file', steps, actual, engine: goodImport.ok ? goodImport.engine : engine }
}

export const SCENARIOS: ScenarioDefinition[] = [
  { id: 1, name: 'Repeatable Read', run: scenario1 },
  { id: 2, name: 'Lost Update', run: scenario2 },
  { id: 3, name: 'Write Skew (Snapshot Isolation)', run: scenario3 },
  { id: 4, name: 'Write Skew (Serializable)', run: scenario4 },
  { id: 5, name: 'Phantom Detection', run: scenario5 },
  { id: 6, name: 'Read Your Writes', run: scenario6 },
  { id: 7, name: 'Crash Before Commit', run: scenario7 },
  { id: 8, name: 'Snapshot + Tail Recovery', run: scenario8 },
  { id: 9, name: 'Corrupt Latest Snapshot Fallback', run: scenario9 },
  { id: 10, name: 'Vacuum Safety (Old Reader)', run: scenario10 },
  { id: 11, name: 'Idempotency After Recovery', run: scenario11 },
  { id: 12, name: 'Transactional Import', run: scenario12 },
]

export function runScenario(id: number): ScenarioOutcome {
  const definition = SCENARIOS.find((s) => s.id === id)
  if (!definition) throw new Error(`unknown scenario ${id}`)
  return definition.run()
}
