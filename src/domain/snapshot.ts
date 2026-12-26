import type { VersionStore } from './version.ts'
import { sha256Hex, stableStringify } from './version.ts'

export interface EngineStats {
  committedCount: number
  abortedCount: number
  siCommittedCount: number
  serializableCommittedCount: number
  writeConflicts: number
  readConflicts: number
  phantomConflicts: number
  vacuumCount: number
  versionsReclaimed: number
}

export function createEmptyStats(): EngineStats {
  return {
    committedCount: 0,
    abortedCount: 0,
    siCommittedCount: 0,
    serializableCommittedCount: 0,
    writeConflicts: 0,
    readConflicts: 0,
    phantomConflicts: 0,
    vacuumCount: 0,
    versionsReclaimed: 0,
  }
}

export interface EngineSnapshot {
  walSequence: number
  logicalClock: number
  versionStore: VersionStore
  processedCommands: Record<string, string>
  nextTransactionId: number
  stats: EngineStats
  checksum: string
}

export function computeSnapshotChecksum(snapshot: Omit<EngineSnapshot, 'checksum'>): string {
  return sha256Hex(
    stableStringify({
      walSequence: snapshot.walSequence,
      logicalClock: snapshot.logicalClock,
      versionStore: snapshot.versionStore,
      processedCommands: snapshot.processedCommands,
      nextTransactionId: snapshot.nextTransactionId,
      stats: snapshot.stats,
    }),
  )
}

export function verifySnapshot(snapshot: EngineSnapshot): boolean {
  const expected = computeSnapshotChecksum({
    walSequence: snapshot.walSequence,
    logicalClock: snapshot.logicalClock,
    versionStore: snapshot.versionStore,
    processedCommands: snapshot.processedCommands,
    nextTransactionId: snapshot.nextTransactionId,
    stats: snapshot.stats,
  })
  return snapshot.checksum === expected
}
