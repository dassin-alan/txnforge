import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, del, commit, commitOk, read, writeThenCommit } from './helpers.ts'
import { latestVersion } from '../src/core/index.ts'

describe('Snapshot Isolation', () => {
  it('SI-19 non-overlapping writes both commit', () => {
    const engine = makeEngine()
    const t1 = begin(engine)
    const t2 = begin(engine)
    set(engine, t1, 'a', '1', 's19-1')
    set(engine, t2, 'b', '2', 's19-2')
    expect(commit(engine, t1, 's19-c1').ok).toBe(true)
    expect(commit(engine, t2, 's19-c2').ok).toBe(true)
  })

  it('SI-20 same-key write-write conflict aborts second committer', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', '0', 's20-0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    set(engine, t1, 'x', '1', 's20-1')
    set(engine, t2, 'x', '2', 's20-2')
    expect(commit(engine, t1, 's20-c1').ok).toBe(true)
    const r2 = commit(engine, t2, 's20-c2')
    expect(r2.ok).toBe(false)
    if (r2.ok) return
    expect(r2.error).toBe('WRITE_CONFLICT')
  })

  it('SI-21 lost update prevented (exactly one winner)', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', '0', 's21-0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    read(engine, t1, 'x')
    read(engine, t2, 'x')
    set(engine, t1, 'x', '1', 's21-1')
    set(engine, t2, 'x', '2', 's21-2')
    const c1 = commit(engine, t1, 's21-c1')
    const c2 = commit(engine, t2, 's21-c2')
    const winners = [c1, c2].filter((c) => c.ok)
    const losers = [c1, c2].filter((c) => !c.ok)
    expect(winners).toHaveLength(1)
    expect(losers).toHaveLength(1)
    expect((losers[0] as { error: string }).error).toBe('WRITE_CONFLICT')
    expect(latestVersion(engine.versionStore, 'x')?.value).toBe('1')
  })

  it('SI-22 delete/write conflict detected', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', 'v', 's22-0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    del(engine, t1, 'x', 's22-d')
    set(engine, t2, 'x', 'new', 's22-s')
    expect(commit(engine, t1, 's22-c1').ok).toBe(true)
    const r2 = commit(engine, t2, 's22-c2')
    expect(r2.ok).toBe(false)
    if (r2.ok) return
    expect(r2.error).toBe('WRITE_CONFLICT')
  })

  it('SI-23 insert/insert conflict on new key', () => {
    const engine = makeEngine()
    const t1 = begin(engine)
    const t2 = begin(engine)
    set(engine, t1, 'brandnew', '1', 's23-1')
    set(engine, t2, 'brandnew', '2', 's23-2')
    expect(commit(engine, t1, 's23-c1').ok).toBe(true)
    const r2 = commit(engine, t2, 's23-c2')
    expect(r2.ok).toBe(false)
    if (r2.ok) return
    expect(r2.error).toBe('WRITE_CONFLICT')
  })

  it('SI-24 write skew allowed under snapshot isolation', () => {
    const engine = makeEngine()
    const setup = begin(engine)
    set(engine, setup, 'doctor/alice', 'on', 's24-1')
    set(engine, setup, 'doctor/bob', 'on', 's24-2')
    commitOk(engine, setup, 's24-c0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    expect(read(engine, t1, 'doctor/alice')).toBe('on')
    expect(read(engine, t1, 'doctor/bob')).toBe('on')
    expect(read(engine, t2, 'doctor/alice')).toBe('on')
    expect(read(engine, t2, 'doctor/bob')).toBe('on')
    set(engine, t1, 'doctor/alice', 'off', 's24-3')
    set(engine, t2, 'doctor/bob', 'off', 's24-4')
    expect(commit(engine, t1, 's24-c1').ok).toBe(true)
    expect(commit(engine, t2, 's24-c2').ok).toBe(true)
    expect(latestVersion(engine.versionStore, 'doctor/alice')?.value).toBe('off')
    expect(latestVersion(engine.versionStore, 'doctor/bob')?.value).toBe('off')
  })

  it('SI-extra read-only transaction commits without conflict', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'x', '1', 'sx-0')
    const t1 = begin(engine)
    read(engine, t1, 'x')
    const t2 = begin(engine)
    set(engine, t2, 'y', '2', 'sx-2')
    commitOk(engine, t2, 'sx-c2')
    expect(commit(engine, t1, 'sx-c1').ok).toBe(true)
  })
})
