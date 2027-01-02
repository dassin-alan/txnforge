import {expect, it} from 'vitest'
import {makeEngine, read, writeThenCommit, begin, set, commitOk} from './helpers.ts'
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
