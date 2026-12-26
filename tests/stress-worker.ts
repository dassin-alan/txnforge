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

export interface StressOutcome {
  storeHash: string
  walHash: string
  metricsSignature: string
  clock: number
  walLength: number
}

export function runDeterministicStress(): StressOutcome {
  const engine: TxnForgeEngine = createTxnForgeEngine()
  const seed = 20260813
  let state = seed >>> 0
  const rand = (): number => {
    state ^= state << 13
    state >>>= 0
    state ^= state >> 17
    state ^= state << 5
    state >>>= 0
    return state / 0x100000000
  }
  const keys: string[] = []
  for (let i = 0; i < 50; i++) keys.push(`key-${String(i).padStart(2, '0')}`)
  const pool: string[] = []
  let begins = 0
  for (let step = 1; step <= 500; step++) {
    if (pool.length === 0 || (pool.length < 6 && rand() < 0.3)) {
      begins += 1
      const r = beginTransaction(engine, rand() < 0.7 ? 'snapshot' : 'serializable', `stress-begin-${begins}`)
      if (!r.ok) throw new Error(`begin failed: ${r.error}`)
      pool.push(r.data.txId)
    }
    const index = Math.floor(rand() * pool.length)
    const txId = pool[index]
    const key = keys[Math.floor(rand() * keys.length)]
    const roll = rand()
    if (roll < 0.3) readValue(engine, txId, key)
    else if (roll < 0.55) setValue(engine, txId, key, `v-${step}`, `stress-set-${step}`)
    else if (roll < 0.7) deleteValue(engine, txId, key, `stress-del-${step}`)
    else scanPrefix(engine, txId, key.slice(0, 4))
    if (rand() < 0.35) {
      if (rand() < 0.85) commitTransaction(engine, txId, `stress-commit-${step}`)
      else abortTransaction(engine, txId, `stress-abort-${step}`)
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
