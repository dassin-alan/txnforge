import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, commit, commitOk, writeThenCommit } from './helpers.ts'
import { beginTransaction, setValue, readValue, commitTransaction, abortTransaction } from '../src/core/index.ts'

describe('Transactions', () => {
  it('TX-11 begin returns deterministic tx id and startTs', () => {
    const engine = makeEngine()
    const r1 = beginTransaction(engine, 'snapshot', 't11-1')
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    expect(r1.data.txId).toBe('tx-1')
    expect(r1.data.startTs).toBe(0)
    const r2 = beginTransaction(engine, 'serializable', 't11-2')
    expect(r2.ok).toBe(true)
    if (!r2.ok) return
    expect(r2.data.txId).toBe('tx-2')
    expect(engine.nextTransactionId).toBe(3)
  })

  it('TX-12 commit marks transaction committed with commitTs', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 't12-s')
    const r = commit(engine, tx, 't12-c')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.commitTs).toBe(1)
    expect(engine.transactions[tx].status).toBe('committed')
    expect(engine.transactions[tx].commitTs).toBe(1)
  })

  it('TX-13 abort marks transaction aborted and discards writes', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 't13-s')
    const r = abortTransaction(engine, tx, 't13-a')
    expect(r.ok).toBe(true)
    expect(engine.transactions[tx].status).toBe('aborted')
    expect(engine.transactions[tx].abortReason).toBe('USER_ABORT')
    expect(engine.versionStore['a']).toBeUndefined()
  })

  it('TX-14 uncommitted writes are invisible to other transactions', () => {
    const engine = makeEngine()
    const t1 = begin(engine)
    set(engine, t1, 'x', 'secret', 't14-s')
    const t2 = begin(engine)
    const r = readValue(engine, t2, 'x')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.value).toBeNull()
  })

  it('TX-15 multi-key commit is atomic (all keys visible)', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 't15-1')
    set(engine, tx, 'b', '2', 't15-2')
    set(engine, tx, 'c', '3', 't15-3')
    const r = commit(engine, tx, 't15-c')
    expect(r.ok).toBe(true)
    const reader = begin(engine)
    const ra = readValue(engine, reader, 'a')
    const rb = readValue(engine, reader, 'b')
    const rc = readValue(engine, reader, 'c')
    expect(ra.ok && ra.data.value).toBe('1')
    expect(rb.ok && rb.data.value).toBe('2')
    expect(rc.ok && rc.data.value).toBe('3')
  })

  it('TX-15b conflicted commit writes nothing (no partial commit)', () => {
    const engine = makeEngine()
    writeThenCommit(engine, 'a', 'base', 't15b-0')
    const t1 = begin(engine)
    const t2 = begin(engine)
    set(engine, t1, 'a', 'x', 't15b-1')
    set(engine, t1, 'b', 'y', 't15b-2')
    set(engine, t1, 'c', 'z', 't15b-3')
    set(engine, t2, 'a', 'w', 't15b-4')
    commitOk(engine, t2, 't15b-c2')
    const r = commit(engine, t1, 't15b-c1')
    expect(r.ok).toBe(false)
    expect(engine.versionStore['b']).toBeUndefined()
    expect(engine.versionStore['c']).toBeUndefined()
    expect(engine.versionStore['a']).toHaveLength(2)
  })

  it('TX-16 commit of aborted transaction is rejected', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 't16-s')
    abortTransaction(engine, tx, 't16-a')
    const r = commitTransaction(engine, tx, 't16-c')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe('TX_NOT_ACTIVE')
  })

  it('TX-17 transaction ids are unique and sequential', () => {
    const engine = makeEngine()
    const ids = [begin(engine), begin(engine), begin(engine)]
    expect(ids).toEqual(['tx-1', 'tx-2', 'tx-3'])
    expect(new Set(ids).size).toBe(3)
  })

  it('TX-18 commit clock is strictly monotonic', () => {
    const engine = makeEngine()
    const ts: number[] = []
    for (let i = 0; i < 5; i++) {
      const tx = begin(engine)
      set(engine, tx, `k${i}`, `v${i}`, `t18-s${i}`)
      ts.push(commitOk(engine, tx, `t18-c${i}`))
    }
    expect(ts).toEqual([1, 2, 3, 4, 5])
    expect(engine.logicalClock).toBe(5)
  })

  it('TX-extra set on committed transaction fails without side effects', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'tx1-s')
    commitOk(engine, tx, 'tx1-c')
    const r = setValue(engine, tx, 'x', '2', 'tx1-s2')
    expect(r.ok).toBe(false)
    expect(engine.versionStore['x']).toHaveLength(1)
  })
})
