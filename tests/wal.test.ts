import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, commitOk } from './helpers.ts'
import {
  verifyWalChecksum,
  crashEngine,
  restoreEngine,
  replayWal,
  appendWalRecord,
} from '../src/core/index.ts'
import type { WalRecord } from '../src/core/index.ts'

function buildWorkloadWrites(count: number): { engine: ReturnType<typeof makeEngine>; txIds: string[] } {
  const engine = makeEngine()
  const txIds: string[] = []
  for (let i = 1; i <= count; i++) {
    const tx = begin(engine)
    txIds.push(tx)
    set(engine, tx, `k${i}`, `v${i}`, `w-s${i}`)
    commitOk(engine, tx, `w-c${i}`)
  }
  return { engine, txIds }
}

describe('WAL', () => {
  it('WAL-41 sequences are contiguous starting at 1', () => {
    const { engine } = buildWorkloadWrites(3)
    const sequences = engine.wal.map((r) => r.sequence)
    expect(sequences).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(engine.walSequence).toBe(9)
  })

  it('WAL-42 every record carries a valid checksum', () => {
    const { engine } = buildWorkloadWrites(5)
    for (const record of engine.wal) {
      expect(verifyWalChecksum(record)).toBe(true)
    }
  })

  it('WAL-43 tampering the content breaks the checksum', () => {
    const { engine } = buildWorkloadWrites(1)
    const tampered = JSON.parse(JSON.stringify(engine.wal[2])) as WalRecord
    tampered.payload = { txId: 'tx-1', key: 'k1', value: 'EVIL' }
    expect(verifyWalChecksum(tampered)).toBe(false)
    const tamperedType = JSON.parse(JSON.stringify(engine.wal[2])) as WalRecord
    tamperedType.type = 'TX_DELETE'
    expect(verifyWalChecksum(tamperedType)).toBe(false)
  })

  it('WAL-44 write records appear before commit record', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'w44-s')
    commitOk(engine, tx, 'w44-c')
    const writeSeq = engine.wal.find((r) => r.type === 'TX_WRITE')?.sequence ?? 0
    const commitSeq = engine.wal.find((r) => r.type === 'TX_COMMIT')?.sequence ?? 0
    expect(writeSeq).toBeLessThan(commitSeq)
  })

  it('WAL-45 crash before commit leaves no data', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 'w45-a')
    set(engine, tx, 'b', '2', 'w45-b')
    const crash = crashEngine(engine, 'w45-crash')
    expect(crash.ok).toBe(true)
    if (!crash.ok) return
    expect(crash.data.durableState.wal.some((r) => r.type === 'TX_WRITE')).toBe(true)
    expect(crash.data.durableState.wal.some((r) => r.type === 'TX_COMMIT')).toBe(false)
    const restore = restoreEngine(crash.data.durableState, 'w45-restore')
    expect(restore.engine.versionStore['a']).toBeUndefined()
    expect(restore.engine.versionStore['b']).toBeUndefined()
  })

  it('WAL-46 crash after commit preserves data', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', 'durable', 'w46-s')
    commitOk(engine, tx, 'w46-c')
    const crash = crashEngine(engine, 'w46-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'w46-restore')
    const versions = restore.engine.versionStore['x']
    expect(versions).toHaveLength(1)
    expect(versions[0].value).toBe('durable')
    expect(restore.engine.logicalClock).toBe(1)
  })

  it('WAL-47 multi-write transaction replays atomically', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 'w47-1')
    set(engine, tx, 'b', '2', 'w47-2')
    set(engine, tx, 'c', '3', 'w47-3')
    commitOk(engine, tx, 'w47-c')
    const outcome = replayWal(engine.wal)
    expect(outcome.versionStore['a']).toHaveLength(1)
    expect(outcome.versionStore['b']).toHaveLength(1)
    expect(outcome.versionStore['c']).toHaveLength(1)
    expect(outcome.versionStore['a'][0].commitTs).toBe(outcome.versionStore['b'][0].commitTs)
    expect(outcome.versionStore['b'][0].commitTs).toBe(outcome.versionStore['c'][0].commitTs)
  })

  it('WAL-48 deterministic replay: 10 runs produce identical state', () => {
    const { engine } = buildWorkloadWrites(8)
    const first = replayWal(engine.wal)
    for (let i = 0; i < 10; i++) {
      const again = replayWal(engine.wal)
      expect(again.versionStore).toEqual(first.versionStore)
      expect(again.logicalClock).toBe(first.logicalClock)
      expect(again.stats).toEqual(first.stats)
      expect(again.nextTransactionId).toBe(first.nextTransactionId)
    }
  })

  it('WAL-extra replay never mutates the original records', () => {
    const { engine } = buildWorkloadWrites(4)
    const before = JSON.stringify(engine.wal)
    replayWal(engine.wal)
    replayWal(engine.wal)
    expect(JSON.stringify(engine.wal)).toBe(before)
  })

  it('WAL-extra appendWalRecord assigns contiguous sequence and checksum', () => {
    const engine = makeEngine()
    const record = appendWalRecord(engine, 'TX_BEGIN', 'tx-9', { txId: 'tx-9', isolation: 'snapshot', startTs: 0 })
    expect(record.sequence).toBe(1)
    expect(verifyWalChecksum(record)).toBe(true)
    const second = appendWalRecord(engine, 'TX_ABORT', 'tx-9', { txId: 'tx-9', commandId: 'c', reason: 'USER_ABORT', result: '{}' })
    expect(second.sequence).toBe(2)
  })
})
