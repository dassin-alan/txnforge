import { describe, it, expect } from 'vitest'
import {
  readVisibleVersion,
  getVersionHistory,
  latestVersion,
  scanVisiblePrefix,
  compareKeysNatural,
} from '../src/domain/version.ts'
import { makeEngine, begin, set, del, commitOk, read, writeThenCommit } from './helpers.ts'
import { scanPrefix } from '../src/core/index.ts'

describe('MVCC', () => {
  it('MVCC-01 initial missing key reads as absent', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    expect(read(engine, tx, 'missing')).toBeNull()
  })

  it('MVCC-02 committed read returns latest committed value', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', 'A', 'c02')
    const tx = begin(engine)
    expect(read(engine, tx, 'x')).toBe('A')
  })

  it('MVCC-03 snapshot read sees value from transaction start', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', 'v1', 'c03a')
    const tx = begin(engine)
    expect(read(engine, tx, 'x')).toBe('v1')
    writeThenCommit(engine, 'x', 'v2', 'c03b')
    expect(read(engine, tx, 'x')).toBe('v1')
  })

  it('MVCC-04 repeatable read across concurrent commit', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', 'A', 'c04a')
    const t1 = begin(engine)
    expect(read(engine, t1, 'x')).toBe('A')
    const t2 = begin(engine)
    set(engine, t2, 'x', 'B', 'c04b-s')
    commitOk(engine, t2, 'c04b-c')
    expect(read(engine, t1, 'x')).toBe('A')
  })

  it('MVCC-05 read-your-writes returns own uncommitted value', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '2', 'c05-s')
    expect(read(engine, tx, 'x')).toBe('2')
  })

  it('MVCC-06 read-your-delete returns absent', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', '1', 'c06a')
    const tx = begin(engine)
    expect(read(engine, tx, 'x')).toBe('1')
    del(engine, tx, 'x', 'c06-d')
    expect(read(engine, tx, 'x')).toBeNull()
  })

  it('MVCC-07 version history accumulates ascending commitTs', () => {
    const engine = makeEngine()
    const t1 = commitOk(engine, (() => {
      const tx = begin(engine)
      set(engine, tx, 'x', '1', 'c07-s1')
      return tx
    })(), 'c07-c1')
    writeThenCommit(engine, 'x', '2', 'c07b')
    const history = getVersionHistory(engine.versionStore, 'x')
    expect(history).toHaveLength(2)
    expect(history.map((v) => v.commitTs)).toEqual([t1, t1 + 1])
    expect(history.every((v, i) => i === 0 || v.commitTs > history[i - 1].commitTs)).toBe(true)
  })

  it('MVCC-08 tombstone makes key invisible to snapshots after delete', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', 'v', 'c08a')
    const tx = begin(engine)
    del(engine, tx, 'x', 'c08-d')
    commitOk(engine, tx, 'c08-c')
    const latest = latestVersion(engine.versionStore, 'x')
    expect(latest?.deleted).toBe(true)
    expect(readVisibleVersion(engine.versionStore, 'x', engine.logicalClock)).toBeNull()
  })

  it('MVCC-09 prefix scan returns matching keys only', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'user/a', '1', 'c09-1')
    set(engine, tx, 'user/b', '2', 'c09-2')
    set(engine, tx, 'other/c', '3', 'c09-3')
    commitOk(engine, tx, 'c09-c')
    const scan = scanVisiblePrefix(engine.versionStore, 'user/', engine.logicalClock)
    expect(scan.map((e) => e.key)).toEqual(['user/a', 'user/b'])
  })

  it('MVCC-10 scan sorts keys naturally (user/2 before user/10)', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'user/10', 'a', 'c10-1')
    set(engine, tx, 'user/2', 'b', 'c10-2')
    set(engine, tx, 'user/1', 'c', 'c10-3')
    commitOk(engine, tx, 'c10-c')
    const reader = begin(engine)
    const result = scanPrefix(engine, reader, 'user/')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.map((e) => e.key)).toEqual(['user/1', 'user/2', 'user/10'])
    expect(compareKeysNatural('user/2', 'user/10')).toBeLessThan(0)
  })

  it('MVCC-extra scan merges own writes and excludes own tombstones', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'user/1', 'x', 'cx-1')
    set(engine, tx, 'user/2', 'y', 'cx-2')
    del(engine, tx, 'user/2', 'cx-3')
    const result = scanPrefix(engine, tx, 'user/')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data).toEqual([{ key: 'user/1', value: 'x' }])
  })
})
