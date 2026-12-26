import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, del, commitOk, read } from './helpers.ts'
import { vacuumVersions, crashEngine, restoreEngine, abortTransaction } from '../src/core/index.ts'

function writeVersion(engine: ReturnType<typeof makeEngine>, key: string, value: string, prefix: string): void {
  const tx = begin(engine)
  set(engine, tx, key, value, `${prefix}-s`)
  commitOk(engine, tx, `${prefix}-c`)
}

describe('Vacuum', () => {
  it('VAC-57 no active transactions reclaims to single version per key', () => {
    const engine = makeEngine()
    for (let i = 1; i <= 4; i++) writeVersion(engine, 'x', `v${i}`, `v57-${i}`)
    for (let i = 1; i <= 3; i++) writeVersion(engine, 'y', `w${i}`, `v57y-${i}`)
    const r = vacuumVersions(engine, 'v57-vac')
    expect(r.ok).toBe(true)
    expect(engine.versionStore['x']).toHaveLength(1)
    expect(engine.versionStore['y']).toHaveLength(1)
    expect(engine.versionStore['x'][0].value).toBe('v4')
  })

  it('VAC-58 active oldest transaction keeps its snapshot readable', () => {
    const engine = makeEngine()
    writeVersion(engine, 'x', 'v1', 'v58-1')
    writeVersion(engine, 'x', 'v2', 'v58-2')
    const oldReader = begin(engine)
    expect(read(engine, oldReader, 'x')).toBe('v2')
    writeVersion(engine, 'x', 'v3', 'v58-3')
    writeVersion(engine, 'x', 'v4', 'v58-4')
    const r = vacuumVersions(engine, 'v58-vac')
    expect(r.ok).toBe(true)
    expect(read(engine, oldReader, 'x')).toBe('v2')
    const versions = engine.versionStore['x']
    expect(versions.some((v) => v.value === 'v2')).toBe(true)
    expect(versions[versions.length - 1].value).toBe('v4')
  })

  it('VAC-59 multiple active transactions use minimum startTs as horizon', () => {
    const engine = makeEngine()
    writeVersion(engine, 'x', 'v1', 'v59-1')
    writeVersion(engine, 'x', 'v2', 'v59-2')
    const older = begin(engine)
    read(engine, older, 'x')
    writeVersion(engine, 'x', 'v3', 'v59-3')
    const newer = begin(engine)
    read(engine, newer, 'x')
    writeVersion(engine, 'x', 'v4', 'v59-4')
    vacuumVersions(engine, 'v59-vac')
    expect(read(engine, older, 'x')).toBe('v2')
    expect(read(engine, newer, 'x')).toBe('v3')
  })

  it('VAC-60 retains the latest version below horizon', () => {
    const engine = makeEngine()
    writeVersion(engine, 'x', 'v1', 'v60-1')
    writeVersion(engine, 'x', 'v2', 'v60-2')
    writeVersion(engine, 'x', 'v3', 'v60-3')
    const reader = begin(engine)
    read(engine, reader, 'x')
    writeVersion(engine, 'x', 'v4', 'v60-4')
    writeVersion(engine, 'x', 'v5', 'v60-5')
    vacuumVersions(engine, 'v60-vac')
    const values = engine.versionStore['x'].map((v) => v.value)
    expect(values).toEqual(['v2', 'v3', 'v4', 'v5'])
  })

  it('VAC-61 retains all versions at or after horizon', () => {
    const engine = makeEngine()
    writeVersion(engine, 'x', 'v1', 'v61-1')
    const reader = begin(engine)
    read(engine, reader, 'x')
    writeVersion(engine, 'x', 'v2', 'v61-2')
    writeVersion(engine, 'x', 'v3', 'v61-3')
    const r = vacuumVersions(engine, 'v61-vac')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.versionsReclaimed).toBe(0)
    expect(engine.versionStore['x']).toHaveLength(3)
  })

  it('VAC-62 tombstone safety: deleted state survives vacuum', () => {
    const engine = makeEngine()
    writeVersion(engine, 'x', 'v1', 'v62-1')
    writeVersion(engine, 'x', 'v2', 'v62-2')
    const killer = begin(engine)
    del(engine, killer, 'x', 'v62-d')
    commitOk(engine, killer, 'v62-c')
    vacuumVersions(engine, 'v62-vac')
    const versions = engine.versionStore['x']
    expect(versions[versions.length - 1].deleted).toBe(true)
    const reader = begin(engine)
    expect(read(engine, reader, 'x')).toBeNull()
  })

  it('VAC-63 visible state unchanged after vacuum', () => {
    const engine = makeEngine()
    const before: Record<string, string | null> = {}
    for (let i = 1; i <= 3; i++) {
      writeVersion(engine, `k${i}`, `v${i}`, `v63-${i}`)
    }
    const killer = begin(engine)
    del(engine, killer, 'k2', 'v63-d')
    commitOk(engine, killer, 'v63-c')
    const reader = begin(engine)
    for (const key of ['k1', 'k2', 'k3']) before[key] = read(engine, reader, key)
    vacuumVersions(engine, 'v63-vac')
    const checker = begin(engine)
    for (const key of ['k1', 'k2', 'k3']) {
      expect(read(engine, checker, key)).toBe(before[key])
    }
  })

  it('VAC-64 vacuum WAL record replays to same version count', () => {
    const engine = makeEngine()
    for (let i = 1; i <= 5; i++) writeVersion(engine, 'x', `v${i}`, `v64-${i}`)
    const r = vacuumVersions(engine, 'v64-vac')
    expect(r.ok).toBe(true)
    const crash = crashEngine(engine, 'v64-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'v64-restore')
    expect(restore.engine.versionStore['x']).toHaveLength(engine.versionStore['x'].length)
    expect(restore.engine.versionStore['x'].map((v) => v.value)).toEqual(engine.versionStore['x'].map((v) => v.value))
  })

  it('VAC-65 vacuum command is idempotent after recovery', () => {
    const engine = makeEngine()
    for (let i = 1; i <= 5; i++) writeVersion(engine, 'x', `v${i}`, `v65-${i}`)
    const first = vacuumVersions(engine, 'vac-X')
    const crash = crashEngine(engine, 'v65-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'v65-restore')
    const versionsBefore = restore.engine.versionStore['x'].length
    const replay = vacuumVersions(restore.engine, 'vac-X')
    expect(replay.ok).toBe(true)
    expect(replay).toEqual(first)
    expect(restore.engine.versionStore['x'].length).toBe(versionsBefore)
    expect(restore.engine.wal.filter((w) => w.type === 'VACUUM')).toHaveLength(1)
  })

  it('VAC-extra finished old transaction allows further reclaim', () => {
    const engine = makeEngine()
    writeVersion(engine, 'x', 'v1', 'vx-1')
    writeVersion(engine, 'x', 'v2', 'vx-2')
    writeVersion(engine, 'x', 'v3', 'vx-3')
    const reader = begin(engine)
    read(engine, reader, 'x')
    writeVersion(engine, 'x', 'v4', 'vx-4')
    writeVersion(engine, 'x', 'v5', 'vx-5')
    writeVersion(engine, 'x', 'v6', 'vx-6')
    const first = vacuumVersions(engine, 'vx-vac1')
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.data.versionsReclaimed).toBeGreaterThan(0)
    abortTransaction(engine, reader, 'vx-abort')
    const second = vacuumVersions(engine, 'vx-vac2')
    expect(second.ok).toBe(true)
    expect(engine.versionStore['x']).toHaveLength(1)
    expect(engine.versionStore['x'][0].value).toBe('v6')
  })
})
