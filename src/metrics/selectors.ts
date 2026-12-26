import type { TxnForgeEngine } from '../engine/engine.ts'
import { countVersions, latestVersion } from '../domain/version.ts'
import { checkEngineInvariants } from '../validation/invariants.ts'

export interface TxnForgeMetrics {
  logicalClock: number
  keyCount: number
  liveKeyCount: number
  tombstoneCount: number
  totalVersionCount: number
  activeTransactionCount: number
  committedCount: number
  abortedCount: number
  siTransactionCount: number
  serializableTransactionCount: number
  writeConflictCount: number
  readConflictCount: number
  phantomConflictCount: number
  walRecordCount: number
  snapshotCount: number
  vacuumCount: number
  versionsReclaimed: number
  lastRecoverySource: string
  processedCommandCount: number
  integrityStatus: string
}

export function selectTxnForgeMetrics(engine: TxnForgeEngine): TxnForgeMetrics {
  let liveKeyCount = 0
  let tombstoneCount = 0
  for (const key of Object.keys(engine.versionStore)) {
    const latest = latestVersion(engine.versionStore, key)
    if (latest && !latest.deleted) liveKeyCount += 1
    for (const version of engine.versionStore[key]) {
      if (version.deleted) tombstoneCount += 1
    }
  }
  const integrity = checkEngineInvariants(engine)
  return {
    logicalClock: engine.logicalClock,
    keyCount: Object.keys(engine.versionStore).length,
    liveKeyCount,
    tombstoneCount,
    totalVersionCount: countVersions(engine.versionStore),
    activeTransactionCount: Object.values(engine.transactions).filter((t) => t.status === 'active').length,
    committedCount: engine.stats.committedCount,
    abortedCount: engine.stats.abortedCount,
    siTransactionCount: engine.stats.siCommittedCount,
    serializableTransactionCount: engine.stats.serializableCommittedCount,
    writeConflictCount: engine.stats.writeConflicts,
    readConflictCount: engine.stats.readConflicts,
    phantomConflictCount: engine.stats.phantomConflicts,
    walRecordCount: engine.wal.length,
    snapshotCount: engine.snapshots.length,
    vacuumCount: engine.stats.vacuumCount,
    versionsReclaimed: engine.stats.versionsReclaimed,
    lastRecoverySource: engine.lastRecoverySource,
    processedCommandCount: Object.keys(engine.processedCommands).length,
    integrityStatus: integrity.ok ? 'ok' : `issues:${integrity.issues.length}`,
  }
}
