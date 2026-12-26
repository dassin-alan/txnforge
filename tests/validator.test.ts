import { describe, it, expect } from 'vitest'
import { makeEngine, begin, set, commitOk } from './helpers.ts'
import {
  validateTxnForgeFile,
  exportTxnForgeFile,
  importTxnForgeFile,
  verifyWalChecksum,
} from '../src/core/index.ts'
import type { TxnForgeFile } from '../src/core/index.ts'
import { deepClone } from '../src/domain/version.ts'

function makeValidFile(): TxnForgeFile {
  const engine = makeEngine()
  const tx1 = begin(engine)
  set(engine, tx1, 'x', 'v1', 'fx-1')
  commitOk(engine, tx1, 'fx-c1')
  const tx1b = begin(engine)
  set(engine, tx1b, 'x', 'v2', 'fx-1b')
  commitOk(engine, tx1b, 'fx-c1b')
  const tx2 = begin(engine)
  set(engine, tx2, 'y', 'v2', 'fx-2')
  commitOk(engine, tx2, 'fx-c2')
  return exportTxnForgeFile(engine)
}

describe('Validator', () => {
  it('VAL-66 null input is rejected without throwing', () => {
    const r = validateTxnForgeFile(null)
    expect(r.ok).toBe(false)
  })

  it('VAL-67 wrong schemaVersion rejected', () => {
    const file = makeValidFile()
    const broken = { ...file, schemaVersion: '2.0' }
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('schemaVersion'))).toBe(true)
  })

  it('VAL-68 fractional logicalClock rejected', () => {
    const file = makeValidFile()
    const r = validateTxnForgeFile({ ...file, logicalClock: 1.5 })
    expect(r.ok).toBe(false)
  })

  it('VAL-69 duplicate transaction id rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.transactions.push(deepClone(broken.transactions[0]))
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('duplicate transaction id'))).toBe(true)
  })

  it('VAL-70 invalid isolation rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.transactions[0].isolation = 'read-committed' as never
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
  })

  it('VAL-71 invalid status rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.transactions[0].status = 'pending' as never
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
  })

  it('VAL-72 broken version order rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.versionStore['x'].reverse()
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('strictly ascending'))).toBe(true)
  })

  it('VAL-73 invalid tombstone (value/deleted mismatch) rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.versionStore['x'][0].deleted = true
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('mismatch'))).toBe(true)
  })

  it('VAL-74 WAL gap rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.wal = broken.wal.filter((r) => r.sequence !== 3)
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('gap'))).toBe(true)
  })

  it('VAL-75 duplicate WAL sequence rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    const record = deepClone(broken.wal[0])
    broken.wal.splice(1, 0, record)
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
  })

  it('VAL-76 invalid WAL type rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.wal[0].type = 'TX_FOOBAR' as never
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
  })

  it('VAL-77 bad WAL checksum rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.wal[0].checksum = '0'.repeat(64)
    expect(verifyWalChecksum(broken.wal[0])).toBe(false)
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('checksum mismatch'))).toBe(true)
  })

  it('VAL-78 bad snapshot checksum rejected', () => {
    const engine = makeEngine()
    for (let i = 1; i <= 8; i++) {
      const tx = begin(engine)
      for (let j = 1; j <= 4; j++) set(engine, tx, `k${i}-${j}`, `v${i}-${j}`, `f78-s${i}-${j}`)
      commitOk(engine, tx, `f78-c${i}`)
    }
    const file = exportTxnForgeFile(engine)
    expect(file.snapshots.length).toBeGreaterThanOrEqual(1)
    const broken = deepClone(file)
    broken.snapshots[0].checksum = 'a'.repeat(64)
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.some((e) => e.includes('snapshots') && e.includes('checksum'))).toBe(true)
  })

  it('VAL-79 invalid processed command value rejected', () => {
    const file = makeValidFile()
    const broken = deepClone(file)
    broken.processedCommands['bad'] = 'not-json{{{'
    const r = validateTxnForgeFile(broken)
    expect(r.ok).toBe(false)
  })

  it('VAL-80 unknown inputs never throw', () => {
    const junkInputs: unknown[] = [
      undefined,
      null,
      42,
      'string',
      true,
      [],
      [1, 2, 3],
      { schemaVersion: '1.0' },
      { schemaVersion: '1.0', logicalClock: 'x', nextTransactionId: 'y', versionStore: 'z' },
      { schemaVersion: '1.0', logicalClock: 0, nextTransactionId: 1, versionStore: { bad: 'not-array' }, transactions: [null], wal: [null], snapshots: [null], processedCommands: { x: 'zzz{{' }, settings: null },
      { versionStore: { 'k': [{ commitTs: 'a' }] } },
      new Date(),
      () => 1,
      { wal: [{ sequence: 1, type: 'TX_WRITE', payload: 5 }] },
    ]
    for (const junk of junkInputs) {
      let threw = false
      let result: unknown = null
      try {
        result = validateTxnForgeFile(junk)
      } catch {
        threw = true
      }
      expect(threw).toBe(false)
      expect(result).not.toBeNull()
    }
  })

  it('VAL-81 transactional import replaces state only after full validation', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'important', 'value', 'f81-s')
    commitOk(engine, tx, 'f81-c')
    const good = exportTxnForgeFile(engine)
    const bad = deepClone(good)
    bad.wal[0].checksum = 'bad'
    const failed = importTxnForgeFile(bad, 'f81-import-bad')
    expect(failed.ok).toBe(false)
    const afterFailed = exportTxnForgeFile(engine)
    expect(afterFailed.versionStore['important']).toEqual(good.versionStore['important'])
    expect(engine.logicalClock).toBe(good.logicalClock)
    const succeeded = importTxnForgeFile(good, 'f81-import-good')
    expect(succeeded.ok).toBe(true)
    if (!succeeded.ok) return
    expect(succeeded.engine.versionStore['important']).toEqual(good.versionStore['important'])
  })

  it('VAL-extra export produces a file that validates', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'a', '1', 'fex-1')
    commitOk(engine, tx, 'fex-c')
    const file = exportTxnForgeFile(engine)
    const r = validateTxnForgeFile(file)
    expect(r.ok).toBe(true)
  })
})
