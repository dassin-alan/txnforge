import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, commitOk } from './helpers.ts'
import {
  beginTransaction,
  setValue,
  deleteValue,
  commitTransaction,
  abortTransaction,
  vacuumVersions,
  createEngineSnapshot,
  crashEngine,
  restoreEngine,
} from '../src/core/index.ts'

describe('Command Idempotency', () => {
  it('ID-32 duplicate begin returns the same transaction', () => {
    const engine = makeEngine()
    const r1 = beginTransaction(engine, 'snapshot', 'dup-begin')
    const r2 = beginTransaction(engine, 'snapshot', 'dup-begin')
    expect(r2).toEqual(r1)
    expect(Object.keys(engine.transactions)).toHaveLength(1)
    expect(engine.nextTransactionId).toBe(2)
  })

  it('ID-33 duplicate set does not append a second WAL record', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    const walBefore = engine.wal.length
    const r1 = setValue(engine, tx, 'x', '1', 'dup-set')
    const r2 = setValue(engine, tx, 'x', '1', 'dup-set')
    expect(r2).toEqual(r1)
    expect(engine.wal.length).toBe(walBefore + 1)
  })

  it('ID-34 duplicate delete does not append a second WAL record', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    const walBefore = engine.wal.length
    const r1 = deleteValue(engine, tx, 'x', 'dup-del')
    const r2 = deleteValue(engine, tx, 'x', 'dup-del')
    expect(r2).toEqual(r1)
    expect(engine.wal.length).toBe(walBefore + 1)
  })

  it('ID-35 duplicate successful commit returns original result without new version', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'id35-s')
    const r1 = commitTransaction(engine, tx, 'dup-commit')
    expect(r1.ok).toBe(true)
    const versionsBefore = engine.versionStore['x'].length
    const walBefore = engine.wal.length
    const clockBefore = engine.logicalClock
    const r2 = commitTransaction(engine, tx, 'dup-commit')
    expect(r2).toEqual(r1)
    expect(engine.versionStore['x'].length).toBe(versionsBefore)
    expect(engine.wal.length).toBe(walBefore)
    expect(engine.logicalClock).toBe(clockBefore)
  })

  it('ID-36 duplicate failed commit returns original failure even after state change', () => {
    const engine = makeEngine()
    const base = begin(engine)
    set(engine, base, 'x', '0', 'id36-0')
    commitOk(engine, base, 'id36-c0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    set(engine, t1, 'x', '1', 'id36-1')
    set(engine, t2, 'x', '2', 'id36-2')
    commitOk(engine, t1, 'id36-c1')
    const r1 = commitTransaction(engine, t2, 'dup-fail')
    expect(r1.ok).toBe(false)
    const r2 = commitTransaction(engine, t2, 'dup-fail')
    expect(r2).toEqual(r1)
    expect(engine.versionStore['x']).toHaveLength(2)
    expect(engine.stats.abortedCount).toBe(1)
  })

  it('ID-37 duplicate abort is idempotent', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'id37-s')
    const r1 = abortTransaction(engine, tx, 'dup-abort')
    const walBefore = engine.wal.length
    const r2 = abortTransaction(engine, tx, 'dup-abort')
    expect(r2).toEqual(r1)
    expect(engine.wal.length).toBe(walBefore)
  })

  it('ID-38 duplicate vacuum is idempotent', () => {
    const engine = makeEngine()
    for (let i = 1; i <= 4; i++) {
      const tx = begin(engine)
      set(engine, tx, 'x', `v${i}`, `id38-s${i}`)
      commitOk(engine, tx, `id38-c${i}`)
    }
    const r1 = vacuumVersions(engine, 'dup-vacuum')
    expect(r1.ok).toBe(true)
    const totalAfter = r1.ok ? r1.data.totalVersionsAfter : -1
    const r2 = vacuumVersions(engine, 'dup-vacuum')
    expect(r2).toEqual(r1)
    const versions = engine.versionStore['x'].length
    expect(versions).toBe(totalAfter)
  })

  it('ID-39 command results survive snapshot', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'id39-s')
    commitOk(engine, tx, 'id39-c')
    createEngineSnapshot(engine, 'id39-snap')
    const replay = commitTransaction(engine, tx, 'id39-c')
    expect(replay.ok).toBe(true)
  })

  it('ID-40 command results survive recovery', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'id40-s')
    const first = commitTransaction(engine, tx, 'commit-X')
    expect(first.ok).toBe(true)
    const crash = crashEngine(engine, 'id40-crash')
    expect(crash.ok).toBe(true)
    if (!crash.ok) return
    const restore = restoreEngine(crash.data.durableState, 'id40-restore')
    const restored = restore.engine
    const again = commitTransaction(restored, tx, 'commit-X')
    expect(again).toEqual(first)
    expect(restored.versionStore['x']).toHaveLength(1)
    expect(restored.logicalClock).toBe(1)
    expect(restored.wal.filter((r) => r.type === 'TX_COMMIT')).toHaveLength(1)
  })
})
