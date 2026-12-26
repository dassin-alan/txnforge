import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, commitOk, read } from './helpers.ts'
import {
  createEngineSnapshot,
  verifySnapshot,
  crashEngine,
  restoreEngine,
  vacuumVersions,
  deleteValue,
} from '../src/core/index.ts'
import type { DurableState } from '../src/core/index.ts'

function buildRecords(engine: ReturnType<typeof makeEngine>, txs: number): void {
  for (let i = 1; i <= txs; i++) {
    const tx = begin(engine)
    for (let j = 1; j <= 4; j++) {
      set(engine, tx, `k/${i}-${j}`, `v${i}-${j}`, `sn-s${i}-${j}`)
    }
    commitOk(engine, tx, `sn-c${i}`)
  }
}

function freshDurable(): DurableState {
  return { snapshots: [], wal: [], settings: { autoCheckpoint: true } }
}

describe('Checkpoint Snapshots', () => {
  it('SN-49 auto checkpoint created after 40 WAL records', () => {
    const engine = makeEngine()
    buildRecords(engine, 7)
    expect(engine.wal.length).toBeGreaterThanOrEqual(40)
    expect(engine.snapshots.length).toBeGreaterThanOrEqual(1)
    const snap = engine.snapshots[0]
    expect(snap.walSequence).toBeGreaterThanOrEqual(40)
    expect(verifySnapshot(snap)).toBe(true)
  })

  it('SN-50 two checkpoints after 80+ records', () => {
    const engine = makeEngine()
    buildRecords(engine, 14)
    expect(engine.wal.length).toBeGreaterThanOrEqual(80)
    expect(engine.snapshots.length).toBeGreaterThanOrEqual(2)
    for (const snap of engine.snapshots) {
      expect(verifySnapshot(snap)).toBe(true)
    }
  })

  it('SN-51 restore from a valid snapshot recovers committed state', () => {
    const engine = makeEngine()
    buildRecords(engine, 7)
    const crash = crashEngine(engine, 'sn51-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'sn51-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('snapshot')
    expect(Object.keys(restore.engine.versionStore).length).toBe(28)
  })

  it('SN-52 snapshot + tail recovery works without WAL prefix', () => {
    const engine = makeEngine()
    buildRecords(engine, 20)
    const crash = crashEngine(engine, 'sn52-crash')
    if (!crash.ok) throw new Error('crash failed')
    const latestSnapshot = crash.data.durableState.snapshots[crash.data.durableState.snapshots.length - 1]
    const tail = crash.data.durableState.wal.filter((r) => r.sequence > latestSnapshot.walSequence)
    expect(tail.length).toBeLessThan(crash.data.durableState.wal.length)
    const trimmed: DurableState = { snapshots: [latestSnapshot], wal: tail, settings: crash.data.durableState.settings }
    const restore = restoreEngine(trimmed, 'sn52-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('snapshot')
    expect(Object.keys(restore.engine.versionStore).length).toBe(Object.keys(engine.versionStore).length)
    for (const key of Object.keys(engine.versionStore)) {
      const before = engine.versionStore[key]
      const after = restore.engine.versionStore[key]
      expect(after).toHaveLength(before.length)
      expect(after[after.length - 1].value).toBe(before[before.length - 1].value)
    }
  })

  it('SN-53 corrupt newest snapshot falls back to previous', () => {
    const engine = makeEngine()
    buildRecords(engine, 20)
    const crash = crashEngine(engine, 'sn53-crash')
    if (!crash.ok) throw new Error('crash failed')
    const snapshots = crash.data.durableState.snapshots
    expect(snapshots.length).toBeGreaterThanOrEqual(2)
    snapshots[snapshots.length - 1].checksum = 'f'.repeat(64)
    const restore = restoreEngine(crash.data.durableState, 'sn53-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('snapshot')
    expect(restore.result.data.baseSnapshotIndex).toBe(snapshots.length - 2)
    expect(Object.keys(restore.engine.versionStore).length).toBe(Object.keys(engine.versionStore).length)
  })

  it('SN-54 all snapshots corrupt forces full WAL replay', () => {
    const engine = makeEngine()
    buildRecords(engine, 7)
    const crash = crashEngine(engine, 'sn54-crash')
    if (!crash.ok) throw new Error('crash failed')
    const snapshots = crash.data.durableState.snapshots
    expect(snapshots.length).toBeGreaterThanOrEqual(1)
    for (const snap of snapshots) snap.checksum = 'deadbeef'.repeat(8)
    const restore = restoreEngine(crash.data.durableState, 'sn54-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('wal-replay')
    expect(Object.keys(restore.engine.versionStore).length).toBe(Object.keys(engine.versionStore).length)
    expect(restore.engine.logicalClock).toBe(engine.logicalClock)
  })

  it('SN-55 processed commands restored from snapshot', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'sn55-s')
    commitOk(engine, tx, 'sn55-commit')
    buildRecords(engine, 7)
    const crash = crashEngine(engine, 'sn55-crash')
    if (!crash.ok) throw new Error('crash failed')
    const latestSnapshot = crash.data.durableState.snapshots[crash.data.durableState.snapshots.length - 1]
    const tail = crash.data.durableState.wal.filter((r) => r.sequence > latestSnapshot.walSequence)
    const restore = restoreEngine({ snapshots: [latestSnapshot], wal: tail, settings: { autoCheckpoint: true } }, 'sn55-restore')
    expect(restore.engine.processedCommands['sn55-commit']).toBeDefined()
    expect(restore.engine.processedCommands['sn55-s']).toBeDefined()
  })

  it('SN-56 tombstones restored correctly from snapshot', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'gone', 'v', 'sn56-s1')
    commitOk(engine, setup, 'sn56-c1')
    const killer = begin(engine)
    deleteValue(engine, killer, 'gone', 'sn56-d')
    commitOk(engine, killer, 'sn56-c2')
    const crash = crashEngine(engine, 'sn56-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'sn56-restore')
    const versions = restore.engine.versionStore['gone']
    expect(versions).toHaveLength(2)
    expect(versions[1].deleted).toBe(true)
    const reader = begin(restore.engine)
    expect(read(restore.engine, reader, 'gone')).toBeNull()
  })
})

describe('Snapshot durability extras', () => {
  it('SN-extra vacuum before crash is replayed identically', () => {
    const engine = makeEngine()
    for (let i = 1; i <= 5; i++) {
      const tx = begin(engine)
      set(engine, tx, 'x', `v${i}`, `snx-s${i}`)
      commitOk(engine, tx, `snx-c${i}`)
    }
    const vacuum = vacuumVersions(engine, 'snx-vacuum')
    expect(vacuum.ok).toBe(true)
    const versionsAfter = engine.versionStore['x'].length
    const crash = crashEngine(engine, 'snx-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'snx-restore')
    expect(restore.engine.versionStore['x'].length).toBe(versionsAfter)
    expect(restore.engine.stats.versionsReclaimed).toBe(engine.stats.versionsReclaimed)
  })

  it('SN-extra manual snapshot participates in recovery', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'sny-s')
    commitOk(engine, tx, 'sny-c')
    createEngineSnapshot(engine, 'sny-manual')
    const crash = crashEngine(engine, 'sny-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'sny-restore')
    expect(restore.result.ok).toBe(true)
    if (!restore.result.ok) return
    expect(restore.result.data.recoverySource).toBe('snapshot')
    expect(restore.engine.versionStore['x']).toHaveLength(1)
  })
})

describe('fresh durable helper guard', () => {
  it('restore from empty durable state yields empty engine', () => {
    const restore = restoreEngine(freshDurable(), 'guard-restore')
    expect(restore.result.ok).toBe(true)
    expect(Object.keys(restore.engine.versionStore)).toHaveLength(0)
    expect(restore.engine.logicalClock).toBe(0)
  })
})
