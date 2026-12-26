import type { TxnForgeEngine, CommandResult } from '../engine/engine.ts'
import {
  activeTransactionsOf,
  appendWalRecordInternal,
  cacheCommandIfValid,
  getCachedCommand,
  maybeAutoCheckpoint,
} from '../engine/engine.ts'
import type { VersionStore, ValueVersion } from '../domain/version.ts'
import { countVersions } from '../domain/version.ts'

export function pruneStoreAtHorizon(store: VersionStore, horizon: number): number {
  let reclaimed = 0
  for (const key of Object.keys(store)) {
    const versions = store[key]
    const keep: ValueVersion[] = []
    let latestBelow: ValueVersion | null = null
    for (const version of versions) {
      if (version.commitTs >= horizon) {
        keep.push(version)
      } else {
        latestBelow = version
      }
    }
    if (latestBelow) keep.push(latestBelow)
    keep.sort((a, b) => a.commitTs - b.commitTs)
    const removed = versions.length - keep.length
    reclaimed += removed
    if (removed > 0) store[key] = keep
  }
  return reclaimed
}

export function vacuumVersions(
  engine: TxnForgeEngine,
  commandId: unknown,
): CommandResult<{ safeHorizon: number; versionsReclaimed: number; totalVersionsAfter: number }> {
  const cached = getCachedCommand(engine, commandId)
  if (cached) return cached as CommandResult<{ safeHorizon: number; versionsReclaimed: number; totalVersionsAfter: number }>
  const actives = activeTransactionsOf(engine)
  const safeHorizon = actives.length > 0 ? Math.min(...actives.map((t) => t.startTs)) : engine.logicalClock + 1
  const reclaimed = pruneStoreAtHorizon(engine.versionStore, safeHorizon)
  engine.stats.vacuumCount += 1
  engine.stats.versionsReclaimed += reclaimed
  const result: CommandResult<{ safeHorizon: number; versionsReclaimed: number; totalVersionsAfter: number }> = {
    ok: true,
    data: { safeHorizon, versionsReclaimed: reclaimed, totalVersionsAfter: countVersions(engine.versionStore) },
  }
  appendWalRecordInternal(engine, 'VACUUM', null, {
    commandId: typeof commandId === 'string' ? commandId : '',
    safeHorizon,
    result: JSON.stringify(result),
  })
  cacheCommandIfValid(engine, commandId, result)
  maybeAutoCheckpoint(engine)
  return result
}
