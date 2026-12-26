import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, del, commit, commitOk, read, writeThenCommit } from './helpers.ts'
import { scanPrefix, latestVersion } from '../src/core/index.ts'

describe('Serializable OCC', () => {
  it('SER-25 read validation aborts on concurrent modification', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', 'A', 'r25-0')
    const t1 = begin(engine, 'serializable')
    expect(read(engine, t1, 'x')).toBe('A')
    writeThenCommit(engine, 'x', 'B', 'r25-1')
    const r = commit(engine, t1, 'r25-c')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('READ_CONFLICT')
  })

  it('SER-26 unchanged reads commit successfully', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', 'A', 'r26-0')
    const t1 = begin(engine, 'serializable')
    expect(read(engine, t1, 'x')).toBe('A')
    writeThenCommit(engine, 'unrelated', 'z', 'r26-1')
    expect(commit(engine, t1, 'r26-c').ok).toBe(true)
  })

  it('SER-27 serializable write skew prevented', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'doctor/alice', 'on', 'r27-1')
    set(engine, setup, 'doctor/bob', 'on', 'r27-2')
    commitOk(engine, setup, 'r27-c0')
    const t1 = begin(engine, 'serializable')
    const t2 = begin(engine, 'serializable')
    read(engine, t1, 'doctor/alice')
    read(engine, t1, 'doctor/bob')
    read(engine, t2, 'doctor/alice')
    read(engine, t2, 'doctor/bob')
    set(engine, t1, 'doctor/alice', 'off', 'r27-3')
    set(engine, t2, 'doctor/bob', 'off', 'r27-4')
    expect(commit(engine, t1, 'r27-c1').ok).toBe(true)
    const r2 = commit(engine, t2, 'r27-c2')
    expect(r2.ok).toBe(false)
    if (r2.ok) return
    expect(r2.error).toBe('READ_CONFLICT')
    expect(latestVersion(engine.versionStore, 'doctor/alice')?.value).toBe('off')
    expect(latestVersion(engine.versionStore, 'doctor/bob')?.value).toBe('on')
  })

  it('SER-28 prefix phantom insert detected', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'order/1', 'v1', 'r28-0')
    const t1 = begin(engine, 'serializable')
    const scan = scanPrefix(engine, t1, 'order/')
    expect(scan.ok).toBe(true)
    if (!scan.ok) return
    expect(scan.data.map((e) => e.key)).toEqual(['order/1'])
    const t2 = begin(engine)
    set(engine, t2, 'order/2', 'v2', 'r28-1')
    commitOk(engine, t2, 'r28-c2')
    const r = commit(engine, t1, 'r28-c1')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('PHANTOM_CONFLICT')
  })

  it('SER-29 prefix phantom delete detected', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'order/1', 'v1', 'r29-1')
    set(engine, setup, 'order/2', 'v2', 'r29-2')
    commitOk(engine, setup, 'r29-c0')
    const t1 = begin(engine, 'serializable')
    scanPrefix(engine, t1, 'order/')
    const t2 = begin(engine)
    del(engine, t2, 'order/1', 'r29-3')
    commitOk(engine, t2, 'r29-c2')
    const r = commit(engine, t1, 'r29-c1')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('PHANTOM_CONFLICT')
  })

  it('SER-30 prefix value change detected', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'order/1', 'v1', 'r30-0')
    const t1 = begin(engine, 'serializable')
    scanPrefix(engine, t1, 'order/')
    writeThenCommit(engine, 'order/1', 'v2', 'r30-1')
    const r = commit(engine, t1, 'r30-c')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('PHANTOM_CONFLICT')
  })

  it('SER-31 unrelated keys do not conflict', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'order/1', 'v1', 'r31-0')
    const t1 = begin(engine, 'serializable')
    scanPrefix(engine, t1, 'order/')
    writeThenCommit(engine, 'user/9', 'x', 'r31-1')
    expect(commit(engine, t1, 'r31-c').ok).toBe(true)
  })

  it('SER-extra read of absent key conflicts with concurrent insert', () => {
    const engine = makeEngine()
    const t1 = begin(engine, 'serializable')
    expect(read(engine, t1, 'ghost')).toBeNull()
    writeThenCommit(engine, 'ghost', 'boo', 'rx-1')
    const r = commit(engine, t1, 'rx-c')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('READ_CONFLICT')
  })
})
