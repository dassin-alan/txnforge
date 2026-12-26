import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, del, commit, commitOk, read } from './helpers.ts'
import {
  beginTransaction,
  setValue,
  deleteValue,
  readValue,
  scanPrefix,
  commitTransaction,
  abortTransaction,
  crashEngine,
  restoreEngine,
  vacuumVersions,
  createEngineSnapshot,
  exportTxnForgeFile,
  importTxnForgeFile,
  verifyWalChecksum,
  verifySnapshot,
  replayWal,
  checkEngineInvariants,
  latestVersion,
  cloneVersionStore,
} from '../src/core/index.ts'
import type { DurableState, TxnForgeEngine } from '../src/core/index.ts'
import { deepClone, stableStringify } from '../src/domain/version.ts'

function buildRecords(engine: TxnForgeEngine, txs: number): void {
  for (let i = 1; i <= txs; i++) {
    const tx = begin(engine)
    for (let j = 1; j <= 4; j++) set(engine, tx, `k/${i}-${j}`, `v${i}-${j}`, `hr-s${i}-${j}`)
    commitOk(engine, tx, `hr-c${i}`)
  }
}

describe('Hidden risk adversarial cases', () => {
  it('HR-01 failed command duplicate returns identical failure', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    commitOk(engine, tx, 'hr01-c')
    const r1 = commitTransaction(engine, tx, 'hr01-dup')
    const r2 = commitTransaction(engine, tx, 'hr01-dup')
    expect(r1.ok).toBe(false)
    expect(r2).toEqual(r1)
    expect(engine.logicalClock).toBe(1)
  })

  it('HR-02 commit duplicate after recovery does not re-apply', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'hr02-s')
    const first = commitTransaction(engine, tx, 'hr02-cmd')
    const crash = crashEngine(engine, 'hr02-crash')
    if (!crash.ok) throw new Error('crash')
    const restore = restoreEngine(crash.data.durableState, 'hr02-restore')
    const replay = commitTransaction(restore.engine, tx, 'hr02-cmd')
    expect(replay).toEqual(first)
    expect(restore.engine.versionStore['x']).toHaveLength(1)
    expect(restore.engine.logicalClock).toBe(1)
  })

  it('HR-03 same key SI conflict exactly one winner', () => {
    const engine = makeEngine()
    const base = begin(engine)
    set(engine, base, 'x', '0', 'hr03-0')
    commitOk(engine, base, 'hr03-c0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    set(engine, t1, 'x', '1', 'hr03-1')
    set(engine, t2, 'x', '2', 'hr03-2')
    const c1 = commit(engine, t1, 'hr03-c1')
    const c2 = commit(engine, t2, 'hr03-c2')
    expect([c1.ok, c2.ok].filter(Boolean)).toHaveLength(1)
    expect(latestVersion(engine.versionStore, 'x')?.value).toBe('1')
  })

  it('HR-04 delete/write conflict first-committer-wins', () => {
    const engine = makeEngine()
    const base = begin(engine)
    set(engine, base, 'x', 'v', 'hr04-0')
    commitOk(engine, base, 'hr04-c0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    del(engine, t1, 'x', 'hr04-d')
    set(engine, t2, 'x', 'new', 'hr04-s')
    commitOk(engine, t1, 'hr04-c1')
    const c2 = commit(engine, t2, 'hr04-c2')
    expect(c2.ok).toBe(false)
    expect(latestVersion(engine.versionStore, 'x')?.deleted).toBe(true)
  })

  it('HR-05 read absent then concurrent insert aborts serializable', () => {
    const engine = makeEngine()
    const t1 = begin(engine, 'serializable')
    expect(read(engine, t1, 'ghost')).toBeNull()
    const t2 = begin(engine)
    set(engine, t2, 'ghost', 'v', 'hr05-s')
    commitOk(engine, t2, 'hr05-c2')
    const c1 = commit(engine, t1, 'hr05-c1')
    expect(c1.ok).toBe(false)
    if (c1.ok) return
    expect(c1.error).toBe('READ_CONFLICT')
  })

  it('HR-06 serializable write skew produces exactly one abort', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'd/a', 'on', 'hr06-1')
    set(engine, setup, 'd/b', 'on', 'hr06-2')
    commitOk(engine, setup, 'hr06-c0')
    const t1 = begin(engine, 'serializable')
    const t2 = begin(engine, 'serializable')
    read(engine, t1, 'd/a')
    read(engine, t1, 'd/b')
    read(engine, t2, 'd/a')
    read(engine, t2, 'd/b')
    set(engine, t1, 'd/a', 'off', 'hr06-3')
    set(engine, t2, 'd/b', 'off', 'hr06-4')
    const c1 = commit(engine, t1, 'hr06-c1')
    const c2 = commit(engine, t2, 'hr06-c2')
    expect(c1.ok).toBe(true)
    expect(c2.ok).toBe(false)
    if (c2.ok) return
    expect(c2.error).toBe('READ_CONFLICT')
    expect(latestVersion(engine.versionStore, 'd/a')?.value).toBe('off')
    expect(latestVersion(engine.versionStore, 'd/b')?.value).toBe('on')
  })

  it('HR-07 prefix phantom insert', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'order/1', 'v', 'hr07-0')
    commitOk(engine, setup, 'hr07-c0')
    const t1 = begin(engine, 'serializable')
    scanPrefix(engine, t1, 'order/')
    const t2 = begin(engine)
    set(engine, t2, 'order/2', 'v', 'hr07-1')
    commitOk(engine, t2, 'hr07-c2')
    const c1 = commit(engine, t1, 'hr07-c1')
    expect(c1.ok).toBe(false)
    if (c1.ok) return
    expect(c1.error).toBe('PHANTOM_CONFLICT')
  })

  it('HR-08 prefix phantom delete', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'order/1', 'v', 'hr08-1')
    set(engine, setup, 'order/2', 'v', 'hr08-2')
    commitOk(engine, setup, 'hr08-c0')
    const t1 = begin(engine, 'serializable')
    scanPrefix(engine, t1, 'order/')
    const t2 = begin(engine)
    del(engine, t2, 'order/2', 'hr08-d')
    commitOk(engine, t2, 'hr08-c2')
    const c1 = commit(engine, t1, 'hr08-c1')
    expect(c1.ok).toBe(false)
    if (c1.ok) return
    expect(c1.error).toBe('PHANTOM_CONFLICT')
  })

  it('HR-09 read-your-write after delete within same tx', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 'hr09-s')
    expect(read(engine, tx, 'a')).toBe('1')
    del(engine, tx, 'a', 'hr09-d')
    expect(read(engine, tx, 'a')).toBeNull()
    commitOk(engine, tx, 'hr09-c')
    expect(latestVersion(engine.versionStore, 'a')?.deleted).toBe(true)
  })

  it('HR-10 scan merges own pending writes', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'user/1', 'old', 'hr10-0')
    commitOk(engine, setup, 'hr10-c0')
    const tx = begin(engine)
    set(engine, tx, 'user/2', 'new', 'hr10-s')
    const scan = scanPrefix(engine, tx, 'user/')
    expect(scan.ok).toBe(true)
    if (!scan.ok) return
    expect(scan.data).toEqual([
      { key: 'user/1', value: 'old' },
      { key: 'user/2', value: 'new' },
    ])
  })

  it('HR-11 scan excludes own tombstones', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'user/1', 'old', 'hr11-0')
    commitOk(engine, setup, 'hr11-c0')
    const tx = begin(engine)
    del(engine, tx, 'user/1', 'hr11-d')
    const scan = scanPrefix(engine, tx, 'user/')
    expect(scan.ok).toBe(true)
    if (!scan.ok) return
    expect(scan.data).toEqual([])
  })

  it('HR-12 crash between TX_WRITE and TX_COMMIT', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'hr12-s')
    expect(engine.wal.some((r) => r.type === 'TX_WRITE')).toBe(true)
    expect(engine.wal.some((r) => r.type === 'TX_COMMIT')).toBe(false)
    const crash = crashEngine(engine, 'hr12-crash')
    if (!crash.ok) throw new Error('crash')
    const restore = restoreEngine(crash.data.durableState, 'hr12-restore')
    expect(restore.engine.versionStore['x']).toBeUndefined()
  })

  it('HR-13 two-key partial WAL transaction never partially applies', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 'hr13-1')
    set(engine, tx, 'b', '2', 'hr13-2')
    const crash = crashEngine(engine, 'hr13-crash')
    if (!crash.ok) throw new Error('crash')
    const restore = restoreEngine(crash.data.durableState, 'hr13-restore')
    expect(restore.engine.versionStore['a']).toBeUndefined()
    expect(restore.engine.versionStore['b']).toBeUndefined()
  })

  it('HR-14 WAL checksum corruption detected', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'hr14-s')
    commitOk(engine, tx, 'hr14-c')
    const tampered = deepClone(engine.wal)
    tampered[1].payload = { txId: 'tx-1', key: 'x', value: 'evil' }
    expect(verifyWalChecksum(tampered[1])).toBe(false)
  })

  it('HR-15 WAL sequence gap detected by validator', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'hr15-s')
    commitOk(engine, tx, 'hr15-c')
    const file = exportTxnForgeFile(engine)
    const broken = deepClone(file)
    broken.wal = broken.wal.filter((r) => r.sequence !== 2)
    const validation = importTxnForgeFile(broken, 'hr15-import')
    expect(validation.ok).toBe(false)
  })

  it('HR-16 real snapshot + tail without WAL prefix', () => {
    const engine = makeEngine()
    buildRecords(engine, 20)
    const crash = crashEngine(engine, 'hr16-crash')
    if (!crash.ok) throw new Error('crash')
    const latest = crash.data.durableState.snapshots[crash.data.durableState.snapshots.length - 1]
    const tail = crash.data.durableState.wal.filter((r) => r.sequence > latest.walSequence)
    const trimmed: DurableState = { snapshots: [latest], wal: tail, settings: { autoCheckpoint: true } }
    const restore = restoreEngine(trimmed, 'hr16-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('snapshot')
    expect(restore.engine.logicalClock).toBe(engine.logicalClock)
    expect(stableStringify(restore.engine.versionStore)).toBe(stableStringify(engine.versionStore))
  })

  it('HR-17 corrupt newest snapshot falls back', () => {
    const engine = makeEngine()
    buildRecords(engine, 20)
    const crash = crashEngine(engine, 'hr17-crash')
    if (!crash.ok) throw new Error('crash')
    const snaps = crash.data.durableState.snapshots
    snaps[snaps.length - 1].checksum = 'e'.repeat(64)
    const restore = restoreEngine(crash.data.durableState, 'hr17-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('snapshot')
    expect(restore.result.data.baseSnapshotIndex).toBe(snaps.length - 2)
  })

  it('HR-18 corrupt all snapshots forces full replay', () => {
    const engine = makeEngine()
    buildRecords(engine, 14)
    const crash = crashEngine(engine, 'hr18-crash')
    if (!crash.ok) throw new Error('crash')
    for (const snap of crash.data.durableState.snapshots) snap.checksum = 'bad'.repeat(21) + 'xx'
    const restore = restoreEngine(crash.data.durableState, 'hr18-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('wal-replay')
    expect(stableStringify(restore.engine.versionStore)).toBe(stableStringify(engine.versionStore))
  })

  it('HR-19 snapshot carries processedCommandIds', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'hr19-s')
    commitOk(engine, tx, 'hr19-commit')
    buildRecords(engine, 7)
    const crash = crashEngine(engine, 'hr19-crash')
    if (!crash.ok) throw new Error('crash')
    const latest = crash.data.durableState.snapshots[crash.data.durableState.snapshots.length - 1]
    expect(latest.processedCommands['hr19-commit']).toBeDefined()
    expect(latest.processedCommands['hr19-s']).toBeDefined()
  })

  it('HR-20 active old reader + vacuum keeps its snapshot', () => {
    const engine = makeEngine()
    const writes = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6']
    for (let i = 0; i < 6; i++) {
      const tx = begin(engine)
      set(engine, tx, 'x', writes[i], `hr20-s${i}`)
      commitOk(engine, tx, `hr20-c${i}`)
    }
    const reader = begin(engine)
    expect(read(engine, reader, 'x')).toBe('v6')
    const tx7 = begin(engine)
    set(engine, tx7, 'x', 'v7', 'hr20-s7')
    commitOk(engine, tx7, 'hr20-c7')
    vacuumVersions(engine, 'hr20-vac')
    expect(read(engine, reader, 'x')).toBe('v6')
    expect(engine.versionStore['x'].some((v) => v.value === 'v6')).toBe(true)
  })

  it('HR-21 two active readers with different startTs both safe', () => {
    const engine = makeEngine()
    const tx1 = begin(engine)
    set(engine, tx1, 'x', 'v1', 'hr21-1')
    commitOk(engine, tx1, 'hr21-c1')
    const early = begin(engine)
    read(engine, early, 'x')
    const tx2 = begin(engine)
    set(engine, tx2, 'x', 'v2', 'hr21-2')
    commitOk(engine, tx2, 'hr21-c2')
    const late = begin(engine)
    read(engine, late, 'x')
    const tx3 = begin(engine)
    set(engine, tx3, 'x', 'v3', 'hr21-3')
    commitOk(engine, tx3, 'hr21-c3')
    vacuumVersions(engine, 'hr21-vac')
    expect(read(engine, early, 'x')).toBe('v1')
    expect(read(engine, late, 'x')).toBe('v2')
  })

  it('HR-22 vacuum + crash + replay keeps reclaimed state', () => {
    const engine = makeEngine()
    for (let i = 1; i <= 5; i++) {
      const tx = begin(engine)
      set(engine, tx, 'x', `v${i}`, `hr22-s${i}`)
      commitOk(engine, tx, `hr22-c${i}`)
    }
    vacuumVersions(engine, 'hr22-vac')
    const countAfter = engine.versionStore['x'].length
    expect(countAfter).toBeLessThan(5)
    const crash = crashEngine(engine, 'hr22-crash')
    if (!crash.ok) throw new Error('crash')
    const restore = restoreEngine(crash.data.durableState, 'hr22-restore')
    expect(restore.engine.versionStore['x'].length).toBe(countAfter)
  })

  it('HR-23 export is a deep clone (caller mutation harmless)', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'hr23-s')
    commitOk(engine, tx, 'hr23-c')
    const exported = exportTxnForgeFile(engine)
    exported.versionStore['x'][0].value = 'MUTATED'
    exported.logicalClock = 999
    exported.wal = []
    exported.processedCommands['hr23-s'] = 'garbage'
    expect(engine.versionStore['x'][0].value).toBe('1')
    expect(engine.logicalClock).toBe(1)
    expect(engine.wal.length).toBeGreaterThan(0)
    expect(engine.processedCommands['hr23-s']).not.toBe('garbage')
  })

  it('HR-24 invalid import does not mutate live engine', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'important', 'value', 'hr24-s')
    commitOk(engine, tx, 'hr24-c')
    const snapshotBefore = stableStringify(engine.versionStore)
    const badFile = { schemaVersion: '1.0', logicalClock: 0, nextTransactionId: 1, versionStore: { bad: 'nope' }, transactions: [], wal: [], snapshots: [], processedCommands: {}, settings: { autoCheckpoint: true } }
    const result = importTxnForgeFile(badFile, 'hr24-import')
    expect(result.ok).toBe(false)
    expect(stableStringify(engine.versionStore)).toBe(snapshotBefore)
    expect(engine.logicalClock).toBe(1)
  })

  it('HR-25 same workload twice deterministic', () => {
    const run = (): string => {
      const engine = makeEngine()
      const tx = begin(engine, 'snapshot', 'd-b1')
      set(engine, tx, 'a', '1', 'd-s1')
      set(engine, tx, 'b', '2', 'd-s2')
      commitOk(engine, tx, 'd-c1')
      const t2 = begin(engine, 'serializable', 'd-b2')
      read(engine, t2, 'a')
      set(engine, t2, 'c', '3', 'd-s3')
      commitOk(engine, t2, 'd-c2')
      vacuumVersions(engine, 'd-vac')
      return stableStringify({ store: engine.versionStore, wal: engine.wal, clock: engine.logicalClock, tx: engine.nextTransactionId })
    }
    expect(run()).toBe(run())
  })

  it('HR-26 500-transaction deterministic workload identical twice', async () => {
    const { runDeterministicStress } = await import('./stress-worker.ts')
    const first = runDeterministicStress()
    const second = runDeterministicStress()
    expect(first).toEqual(second)
    expect(first.clock).toBeGreaterThan(0)
  })

  it('HR-extra invariants hold after every hidden risk operation', () => {
    const engine = makeEngine()
    buildRecords(engine, 14)
    vacuumVersions(engine, 'hrx-vac')
    expect(checkEngineInvariants(engine).ok).toBe(true)
    const crash = crashEngine(engine, 'hrx-crash')
    if (!crash.ok) throw new Error('crash')
    const restore = restoreEngine(crash.data.durableState, 'hrx-restore')
    expect(checkEngineInvariants(restore.engine).ok).toBe(true)
    const tx = begin(restore.engine)
    set(restore.engine, tx, 'fresh', '1', 'hrx-s')
    commitOk(restore.engine, tx, 'hrx-c')
    expect(checkEngineInvariants(restore.engine).ok).toBe(true)
  })

  it('HR-extra cloneVersionStore does not share references', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'hrc-s')
    commitOk(engine, tx, 'hrc-c')
    const clone = cloneVersionStore(engine.versionStore)
    clone['x'][0].value = 'CHANGED'
    expect(engine.versionStore['x'][0].value).toBe('1')
  })
})

describe('Unused imports guard', () => {
  it('keeps imported symbols live', () => {
    expect([createEngineSnapshot, verifySnapshot, replayWal, beginTransaction, setValue, deleteValue, readValue, commitTransaction, abortTransaction, verifyWalChecksum, latestVersion, exportTxnForgeFile, importTxnForgeFile, vacuumVersions, crashEngine, restoreEngine]).toBeDefined()
  })
})
