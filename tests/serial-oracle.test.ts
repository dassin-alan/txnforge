import { it, expect } from 'vitest'
import { abortTransaction, replayWal, createEngineSnapshot, crashEngine, restoreEngine } from '../src/core/index.ts'
import { begin, makeEngine, read, commit, commitOk, set } from './helpers.ts'

type Observation = { readKey: number; seen: string | null; writeKey: number }

function orders(ids: number[]): number[][] {
  if (!ids.length) return [[]]
  return ids.flatMap(i => orders(ids.filter(j => j !== i)).map(rest => [i, ...rest]))
}

// Independent of version numbers, the commit validator and replay code.
// Each writer owns one previously absent key and publishes its own ID.
function hasWitness(committed: Observation[]): boolean {
  return orders(committed.map((_, i) => i)).some(order => {
    const state = new Map<number, string>()
    for (const i of order) {
      const op = committed[i]
      if ((state.get(op.readKey) ?? null) !== op.seen) return false
      state.set(op.writeKey, String(op.writeKey))
    }
    return true
  })
}

for (const isolation of ['snapshot', 'serializable'] as const) {
  it(isolation + ' ring histories, all commit orders with 2 to 5 actors', () => {
    let runs = 0
    for (let n = 2; n <= 5; n++) {
      const ids = Array.from({ length: n }, (_, i) => i)
      for (const schedule of orders(ids)) {
        for (const cancel of [false, true]) {
          const db = makeEngine()
          const active = ids.map(() => begin(db, isolation))
          const history: Observation[] = []
          for (const i of runs % 4 < 2 ? ids : ids.slice().reverse()) {
            const readKey = (i + 1) % n
            history[i] = { readKey, seen: read(db, active[i], 'k' + readKey), writeKey: i }
            expect(history[i].seen).toBeNull()
            set(db, active[i], 'k' + i, String(i), 'write-' + i)
          }
          const committed: Observation[] = []
          for (const i of schedule) {
            if (cancel && i === 0) {
              expect(abortTransaction(db, active[i], 'abort').ok).toBe(true)
              continue
            }
            const result = commit(db, active[i], 'commit-' + i)
            if (result.ok) committed.push(history[i])
            else expect(result.error).toBe('READ_CONFLICT')
          }
          expect(committed.length).toBeGreaterThan(0)
          if (isolation === 'snapshot') expect(committed).toHaveLength(n - Number(cancel))
          expect(hasWitness(committed)).toBe(cancel || isolation === 'serializable')
          expect(Object.keys(db.versionStore).sort()).toEqual(committed.map(x => 'k' + x.writeKey).sort())
          runs++
        }
      }
    }
    expect(runs).toBe(304)
  })
}

it('every durable cut retains exactly the committed pairs, with or without a checkpoint', () => {
  const db = makeEngine()
  const expected: string[][] = [[]]
  const committed: string[] = []
  for (let i = 0; i < 8; i++) {
    const id = begin(db)
    set(db, id, 'a' + i, 'left', 'left-' + i)
    set(db, id, 'b' + i, 'right', 'right-' + i)
    while (expected.length <= db.wal.length) expected.push([...committed])
    if (i % 3 === 0) expect(abortTransaction(db, id, 'abort-' + i).ok).toBe(true)
    else {
      commitOk(db, id, 'commit-' + i)
      committed.push('a' + i, 'b' + i)
    }
    expected.push([...committed])
    if (i === 3) expect(createEngineSnapshot(db, 'save').ok).toBe(true)
  }
  for (let cut = 0; cut <= db.wal.length; cut++) {
    const prefix = db.wal.slice(0, cut)
    const recovered = replayWal(prefix)
    expect(recovered.corruptAtSequence).toBeNull()
    expect(Object.keys(recovered.versionStore).sort()).toEqual(expected[cut].sort())
    expect(replayWal(prefix).versionStore).toEqual(recovered.versionStore)
    if (cut > 0) {
      const broken = prefix.slice()
      broken[cut - 1] = { ...broken[cut - 1], checksum: 'bad' }
      const partial = replayWal(broken)
      expect(partial.corruptAtSequence).toBe(prefix[cut - 1].sequence)
      expect(Object.keys(partial.versionStore).sort()).toEqual(expected[cut - 1].sort())
    }
  }
  const beforeCrash = structuredClone(db.versionStore)
  const crashed = crashEngine(db, 'crash')
  if (!crashed.ok) throw new Error(crashed.error)
  expect(restoreEngine(crashed.data.durableState, 'restore').engine.versionStore).toEqual(beforeCrash)
})
