import { describe, it, expect } from 'vitest'
import {
  createTxnForgeEngine,
  beginTransaction,
  readValue,
  scanPrefix,
  setValue,
  deleteValue,
  commitTransaction,
  abortTransaction,
  selectTxnForgeMetrics,
} from '../src/core/index.ts'
import type { TxnForgeEngine } from '../src/core/index.ts'
import { sha256Hex, stableStringify } from '../src/domain/version.ts'

const SEED = 20260813

function makePrng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state ^= state << 13
    state >>>= 0
    state ^= state >> 17
    state ^= state << 5
    state >>>= 0
    return state / 0x100000000
  }
}

interface WorkloadOutcome {
  storeHash: string
  walHash: string
  metricsSignature: string
  clock: number
  walLength: number
}

function runDeterministicWorkload(): WorkloadOutcome {
  const engine: TxnForgeEngine = createTxnForgeEngine()
  const rand = makePrng(SEED)
  const keys: string[] = []
  for (let i = 0; i < 50; i++) keys.push(`key-${String(i).padStart(2, '0')}`)
  const pool: Array<{ txId: string }> = []
  let begins = 0

  const beginNew = (iso: 'snapshot' | 'serializable'): string => {
    begins += 1
    const r = beginTransaction(engine, iso, `stress-begin-${begins}`)
    if (!r.ok) throw new Error(`begin failed: ${r.error}`)
    pool.push({ txId: r.data.txId })
    return r.data.txId
  }

  for (let step = 1; step <= 500; step++) {
    if (pool.length === 0 || (pool.length < 6 && rand() < 0.3)) {
      beginNew(rand() < 0.7 ? 'snapshot' : 'serializable')
    }
    const index = Math.floor(rand() * pool.length)
    const { txId } = pool[index]
    const key = keys[Math.floor(rand() * keys.length)]
    const roll = rand()
    if (roll < 0.3) {
      readValue(engine, txId, key)
    } else if (roll < 0.55) {
      setValue(engine, txId, key, `v-${step}`, `stress-set-${step}`)
    } else if (roll < 0.7) {
      deleteValue(engine, txId, key, `stress-del-${step}`)
    } else {
      scanPrefix(engine, txId, key.slice(0, 4))
    }
    if (rand() < 0.35) {
      if (rand() < 0.85) {
        commitTransaction(engine, txId, `stress-commit-${step}`)
      } else {
        abortTransaction(engine, txId, `stress-abort-${step}`)
      }
      pool.splice(index, 1)
    }
  }

  const metrics = selectTxnForgeMetrics(engine)
  return {
    storeHash: sha256Hex(stableStringify(engine.versionStore)),
    walHash: sha256Hex(stableStringify(engine.wal)),
    metricsSignature: stableStringify([
      metrics.logicalClock,
      metrics.liveKeyCount,
      metrics.tombstoneCount,
      metrics.totalVersionCount,
      metrics.committedCount,
      metrics.abortedCount,
      metrics.siTransactionCount,
      metrics.serializableTransactionCount,
      metrics.writeConflictCount,
      metrics.readConflictCount,
      metrics.phantomConflictCount,
      metrics.walRecordCount,
      metrics.snapshotCount,
      metrics.vacuumCount,
      metrics.versionsReclaimed,
      metrics.processedCommandCount,
    ]),
    clock: metrics.logicalClock,
    walLength: metrics.walRecordCount,
  }
}

describe('Determinism', () => {
  it('DET-01 same seed twice produces identical store, WAL and metrics', () => {
    const first = runDeterministicWorkload()
    const second = runDeterministicWorkload()
    expect(first.storeHash).toBe(second.storeHash)
    expect(first.walHash).toBe(second.walHash)
    expect(first.metricsSignature).toBe(second.metricsSignature)
    expect(first.clock).toBeGreaterThan(0)
    expect(first.walLength).toBeGreaterThan(0)
  })

  it('DET-02 workload covers all operation kinds', () => {
    const engine = createTxnForgeEngine()
    const rand = makePrng(SEED)
    const pool: string[] = []
    let begins = 0
    const kinds = new Set<string>()
    for (let step = 1; step <= 500; step++) {
      if (pool.length === 0 || (pool.length < 6 && rand() < 0.3)) {
        begins += 1
        const r = beginTransaction(engine, rand() < 0.7 ? 'snapshot' : 'serializable', `stress-begin-${begins}`)
        if (!r.ok) throw new Error('begin failed')
        pool.push(r.data.txId)
      }
      const index = Math.floor(rand() * pool.length)
      const txId = pool[index]
      const key = `key-${Math.floor(rand() * 50)}`
      const roll = rand()
      if (roll < 0.3) {
        readValue(engine, txId, key)
        kinds.add('get')
      } else if (roll < 0.55) {
        setValue(engine, txId, key, `v-${step}`, `stress-set-${step}`)
        kinds.add('set')
      } else if (roll < 0.7) {
        deleteValue(engine, txId, key, `stress-del-${step}`)
        kinds.add('delete')
      } else {
        scanPrefix(engine, txId, key.slice(0, 4))
        kinds.add('scan')
      }
      if (rand() < 0.35) {
        if (rand() < 0.85) {
          const c = commitTransaction(engine, txId, `stress-commit-${step}`)
          if (!c.ok) kinds.add('commit-conflict')
          else kinds.add('commit')
        } else {
          abortTransaction(engine, txId, `stress-abort-${step}`)
          kinds.add('abort')
        }
        pool.splice(index, 1)
      }
    }
    for (const kind of ['get', 'set', 'delete', 'scan', 'commit', 'abort']) {
      expect(kinds.has(kind)).toBe(true)
    }
  })

  it('DET-03 sha256 known vectors hold in the deterministic layer', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('DET-04 prng is stable across calls', () => {
    const a = makePrng(SEED)
    const b = makePrng(SEED)
    const seqA: number[] = []
    const seqB: number[] = []
    for (let i = 0; i < 100; i++) {
      seqA.push(a())
      seqB.push(b())
    }
    expect(seqA).toEqual(seqB)
  })
})
