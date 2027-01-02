import {expect, it} from 'vitest'
import {makeEngine, read, writeThenCommit, begin, set, commit, commitOk} from './helpers.ts'
import {
  createEngineSnapshot, crashEngine, restoreEngine, previewWal,
  exportTxnForgeFile, importTxnForgeFile, abortTransaction,
} from '../src/core/index.ts'

function recovered() {
  const source = makeEngine()
  writeThenCommit(source, 'a', 'original', 'seed')
  createEngineSnapshot(source, 'checkpoint')
  const crash = crashEngine(source, 'stop')
  if (!crash.ok) throw new Error(crash.error)
  return restoreEngine(crash.data.durableState, 'resume').engine
}

it('empty WAL after restore still contains the committed checkpoint', () => {
  const db = recovered()
  expect(db.wal).toEqual([])
  const preview = previewWal(db, 0)!
  expect(preview.versionStore).toEqual(db.versionStore)
})

it('exports with an empty or uncommitted tail recover the checkpoint and sequence', () => {
  const db = recovered()
  for (const phase of ['empty', 'pending', 'committed']) {
    if (phase === 'pending') begin(db)
    if (phase === 'committed') writeThenCommit(db, 'new', 'tail', 'after')
    const result = importTxnForgeFile(exportTxnForgeFile(db))
    if (!result.ok) throw new Error(result.errors.join(', '))
    expect(result.engine.walSequence).toBe(db.walSequence)
    expect(result.engine.versionStore).toEqual(db.versionStore)
    expect(result.engine.stats.committedCount).toEqual(db.stats.committedCount)
  }
})

it('every tail cut preserves values, versions and rollback without reading a future snapshot', () => {
  const db = recovered()
  const base = structuredClone(db.versionStore)
  const before = db.walSequence
  const update = begin(db)
  set(db, update, 'a', 'second', 'change')
  set(db, update, 'b', 'paired', 'pair')
  const clock = commitOk(db, update, 'publish')
  const commitBoundary = db.wal.length
  createEngineSnapshot(db, 'later')
  const rolledBack = begin(db)
  set(db, rolledBack, 'c', 'hidden', 'pending')
  expect(abortTransaction(db, rolledBack, 'roll-back').ok).toBe(true)
  const live = structuredClone(db)
  const committed = {
    a: [...base.a, {key:'a', value:'second', txId:update, commitTs:clock, deleted:false}],
    b: [{key:'b', value:'paired', txId:update, commitTs:clock, deleted:false}],
  }
  for (let cut = 0; cut <= db.wal.length; cut++) {
    const preview = previewWal(db, cut)!
    expect(preview.verifiedRecords).toBe(cut)
    expect(preview.versionStore).toEqual(cut >= commitBoundary ? committed : base)
    expect(preview.stats.committedCount).toBe(cut >= commitBoundary ? 2 : 1)
    if (cut > 0) {
      const broken = structuredClone(db)
      broken.wal[cut - 1].checksum = 'bad'
      const partial = previewWal(broken, cut)!
      expect(partial.corruptAtSequence).toBe(before + cut)
      expect(partial.versionStore).toEqual(cut > commitBoundary ? committed : base)
    }
    preview.versionStore.a[0].value = 'preview-only'
    expect(db).toEqual(live)
  }
  db.snapshots[0].checksum = 'invalid'
  expect(previewWal(db, 0)).toBeNull()
  expect(previewWal(db, db.wal.length)).toBeNull()
})

it('does not import a tail without the matching recovery base or with phantom data', () => {
  const db = recovered()
  writeThenCommit(db, 'b', 'new', 'next')
  const file = exportTxnForgeFile(db)
  expect(importTxnForgeFile({...file, snapshots:[]}).ok).toBe(false)
  file.versionStore.a[0].value = 'altered'
  expect(importTxnForgeFile(file).ok).toBe(false)
})

it('accepts all writers without dependencies and validates a prior nonempty read', () => {
  const db = makeEngine()
  writeThenCommit(db, 'initial', 'nonempty', 'before')
  const ids = Array.from({length:5}, () => begin(db, 'serializable'))
  ids.forEach((id, i) => {
    expect(read(db, id, 'initial')).toBe('nonempty')
    set(db, id, 'own-' + i, String(i), 'update-' + i)
  })
  ids.reverse().forEach((id, i) => commitOk(db, id, 'commit-' + i))
  expect(db.stats.committedCount).toBe(6)
})

it('rejects a valid later checkpoint taken from a different WAL branch', () => {
  const left = recovered()
  const right = structuredClone(left)
  writeThenCommit(left, 'a', 'A', 'left')
  writeThenCommit(right, 'a', 'B', 'right')
  createEngineSnapshot(left, 'left-snap')
  createEngineSnapshot(right, 'right-snap')
  const file = exportTxnForgeFile(left)
  expect(importTxnForgeFile(file).ok).toBe(true)
  file.snapshots[file.snapshots.length - 1] = right.snapshots.at(-1)!
  expect(importTxnForgeFile(file).ok).toBe(false)
})

it('keeps commit retries stable when two branches wrote identical versions', () => {
  const db = recovered()
  const id = begin(db)
  set(db, id, 'a', 'same', 'write')
  const other = structuredClone(db)
  const receipt = commit(db, id, 'original-commit')
  expect(receipt.ok).toBe(true)
  expect(commit(other, id, 'different-commit')).toEqual(receipt)
  createEngineSnapshot(db, 'checkpoint-A')
  createEngineSnapshot(other, 'checkpoint-B')
  expect(other.versionStore).toEqual(db.versionStore)
  const file = exportTxnForgeFile(db)
  const valid = importTxnForgeFile(file)
  if (!valid.ok) throw new Error(valid.errors.join(', '))
  const restored = restoreEngine(valid.engine, 'resume-again').engine
  expect(commit(restored, id, 'original-commit')).toEqual(receipt)
  expect(restored.wal).toEqual([])
  file.snapshots[file.snapshots.length - 1] = other.snapshots.at(-1)!
  expect(commit(restoreEngine(file, 'probe').engine, id, 'original-commit'))
    .toEqual({ok:false, error:'TX_NOT_FOUND'})
  expect(importTxnForgeFile(file).ok).toBe(false)
})

it('rejects missing or replaced WAL receipts on import, without requiring a snapshot', () => {
  const db = makeEngine()
  writeThenCommit(db, 'a', 'first', 'seed')
  const id = begin(db)
  expect(abortTransaction(db, id, 'abort').ok).toBe(true)
  const file = exportTxnForgeFile(db)
  expect(importTxnForgeFile(file).ok).toBe(true)
  delete file.processedCommands['seed-c']
  expect(importTxnForgeFile(file).ok).toBe(false)
  const replaced = exportTxnForgeFile(db)
  replaced.processedCommands.abort = replaced.processedCommands['seed-c']
  expect(importTxnForgeFile(replaced).ok).toBe(false)
})

it('can round trip a WAL-only recovery with both old and newly committed values', () => {
  const db = makeEngine()
  db.settings.autoCheckpoint = false
  writeThenCommit(db, 'a', 'first', 'seed')
  const crash = crashEngine(db, 'down')
  if (!crash.ok) throw new Error(crash.error)
  const resumed = restoreEngine(crash.data.durableState, 'up').engine
  writeThenCommit(resumed, 'b', 'second', 'more')
  const copy = importTxnForgeFile(exportTxnForgeFile(resumed))
  if (!copy.ok) throw new Error(copy.errors.join(', '))
  expect(copy.engine.versionStore).toEqual(resumed.versionStore)
  const again = restoreEngine(copy.engine, 'again')
  expect(again.engine.versionStore).toEqual(resumed.versionStore)
})

it('stops real recovery at the first missing record and excludes later commits', () => {
  const db = recovered()
  writeThenCommit(db, 'a', 'first', 'first')
  writeThenCommit(db, 'b', 'second', 'second')
  const gap = db.wal.splice(db.wal.findIndex(r => r.type === 'TX_COMMIT'), 1)[0]
  const {result, engine} = restoreEngine(db, 'resume-gap')
  if (!result.ok) throw new Error(result.error)
  expect(result.data.corruptAtSequence).toBe(gap.sequence)
  expect(engine.walSequence).toBe(gap.sequence - 1)
  expect(engine.versionStore).toEqual(db.snapshots[0].versionStore)
})

it('rejects conflicting transaction metadata even after a WAL-only recovery', () => {
  const db = makeEngine()
  writeThenCommit(db, 'a', 'saved', 'seed')
  const file = exportTxnForgeFile(db)
  file.transactions[0].status = 'active'
  file.transactions[0].commitTs = null
  expect(importTxnForgeFile(file).ok).toBe(false)
})

it('accepts repeated checkpoints with pending writes across a WAL boundary', () => {
  const db = recovered()
  const id = begin(db)
  set(db, id, 'k', 'v', 'pending')
  createEngineSnapshot(db, 'one')
  createEngineSnapshot(db, 'two')
  commitOk(db, id, 'publish')
  createEngineSnapshot(db, 'three')
  const result = importTxnForgeFile(exportTxnForgeFile(db))
  if (!result.ok) throw new Error(result.errors.join(', '))
  expect(restoreEngine(result.engine, 'again').engine.versionStore).toEqual(db.versionStore)
})
