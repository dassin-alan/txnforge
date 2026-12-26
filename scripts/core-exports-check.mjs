import { createTxnForgeEngine } from '../.build-core/core/index.js'
import { beginTransaction } from '../.build-core/core/index.js'
import { readValue } from '../.build-core/core/index.js'
import { setValue } from '../.build-core/core/index.js'
import { deleteValue } from '../.build-core/core/index.js'
import { scanPrefix } from '../.build-core/core/index.js'
import { commitTransaction } from '../.build-core/core/index.js'
import { abortTransaction } from '../.build-core/core/index.js'
import { validateWriteConflicts } from '../.build-core/core/index.js'
import { validateSerializableReads } from '../.build-core/core/index.js'
import { appendWalRecord } from '../.build-core/core/index.js'
import { verifyWalChecksum } from '../.build-core/core/index.js'
import { replayWal } from '../.build-core/core/index.js'
import { createEngineSnapshot } from '../.build-core/core/index.js'
import { verifySnapshot } from '../.build-core/core/index.js'
import { restoreEngine } from '../.build-core/core/index.js'
import { vacuumVersions } from '../.build-core/core/index.js'
import { validateTxnForgeFile } from '../.build-core/core/index.js'
import { checkEngineInvariants } from '../.build-core/core/index.js'
import { exportTxnForgeFile } from '../.build-core/core/index.js'
import { importTxnForgeFile } from '../.build-core/core/index.js'
import { selectTxnForgeMetrics } from '../.build-core/core/index.js'

const requiredExports = {
  createTxnForgeEngine,
  beginTransaction,
  readValue,
  setValue,
  deleteValue,
  scanPrefix,
  commitTransaction,
  abortTransaction,
  validateWriteConflicts,
  validateSerializableReads,
  appendWalRecord,
  verifyWalChecksum,
  replayWal,
  createEngineSnapshot,
  verifySnapshot,
  restoreEngine,
  vacuumVersions,
  validateTxnForgeFile,
  checkEngineInvariants,
  exportTxnForgeFile,
  importTxnForgeFile,
  selectTxnForgeMetrics,
}

for (const [name, value] of Object.entries(requiredExports)) {
  if (typeof value !== 'function') {
    console.error(`CORE EXPORT MISSING OR NOT A FUNCTION: ${name}`)
    process.exit(1)
  }
}

const engine = createTxnForgeEngine()
const begin = beginTransaction(engine, 'snapshot', 'core-export-begin')
if (!begin.ok) {
  console.error('core export smoke: begin failed')
  process.exit(1)
}
const set = setValue(engine, begin.data.txId, 'smoke/key', 'value', 'core-export-set')
if (!set.ok) {
  console.error('core export smoke: set failed')
  process.exit(1)
}
const commit = commitTransaction(engine, begin.data.txId, 'core-export-commit')
if (!commit.ok || commit.data.commitTs !== 1) {
  console.error('core export smoke: commit failed')
  process.exit(1)
}
const reader = beginTransaction(engine, 'snapshot', 'core-export-reader')
if (!reader.ok) {
  console.error('core export smoke: reader begin failed')
  process.exit(1)
}
const read = readValue(engine, reader.data.txId, 'smoke/key')
if (!read.ok || read.data.value !== 'value') {
  console.error('core export smoke: read failed')
  process.exit(1)
}
const scan = scanPrefix(engine, reader.data.txId, 'smoke/')
if (!scan.ok || scan.data.length !== 1) {
  console.error('core export smoke: scan failed')
  process.exit(1)
}
const exported = exportTxnForgeFile(engine)
const validated = validateTxnForgeFile(exported)
if (!validated.ok) {
  console.error('core export smoke: exported file failed validation', validated.errors.slice(0, 5))
  process.exit(1)
}
const imported = importTxnForgeFile(exported, 'core-export-import')
if (!imported.ok) {
  console.error('core export smoke: import failed')
  process.exit(1)
}
const invariants = checkEngineInvariants(imported.engine)
if (!invariants.ok) {
  console.error('core export smoke: invariants failed', invariants.issues.slice(0, 5))
  process.exit(1)
}
const metrics = selectTxnForgeMetrics(engine)
if (metrics.liveKeyCount !== 1 || metrics.logicalClock !== 1) {
  console.error('core export smoke: metrics mismatch')
  process.exit(1)
}
const vacuum = vacuumVersions(engine, 'core-export-vacuum')
if (!vacuum.ok) {
  console.error('core export smoke: vacuum failed')
  process.exit(1)
}
const walAppend = appendWalRecord(engine, 'TX_BEGIN', 'tx-99', { txId: 'tx-99', isolation: 'snapshot', startTs: engine.logicalClock })
if (!verifyWalChecksum(walAppend)) {
  console.error('core export smoke: wal checksum failed')
  process.exit(1)
}
const replay = replayWal(engine.wal)
if (replay.versionStore['smoke/key'] === undefined) {
  console.error('core export smoke: replay failed')
  process.exit(1)
}
const snapshot = createEngineSnapshot(engine, 'core-export-snapshot')
if (!snapshot.ok || !verifySnapshot(engine.snapshots[engine.snapshots.length - 1])) {
  console.error('core export smoke: snapshot failed')
  process.exit(1)
}
const conflictsCheck = validateWriteConflicts(engine, engine.transactions[reader.data.txId])
if (!Array.isArray(conflictsCheck)) {
  console.error('core export smoke: validateWriteConflicts failed')
  process.exit(1)
}
const serializableCheck = validateSerializableReads(engine, engine.transactions[reader.data.txId])
if (serializableCheck.error !== null) {
  console.error('core export smoke: validateSerializableReads failed')
  process.exit(1)
}
const deleted = deleteValue(engine, reader.data.txId, 'smoke/key', 'core-export-delete')
if (!deleted.ok) {
  console.error('core export smoke: delete failed')
  process.exit(1)
}
const aborted = abortTransaction(engine, reader.data.txId, 'core-export-abort')
if (!aborted.ok) {
  console.error('core export smoke: abort failed')
  process.exit(1)
}
const restore = restoreEngine({ snapshots: engine.snapshots, wal: engine.wal, settings: { autoCheckpoint: true } }, 'core-export-restore')
if (!restore.result.ok) {
  console.error('core export smoke: restore failed')
  process.exit(1)
}

console.log(`CORE EXPORTS OK (${Object.keys(requiredExports).length} verified, full smoke pipeline passed)`)
