import type { TxnForgeEngine, CommandResult } from '../engine/engine.ts'
import {
  cacheCommandIfValid,
  createSnapshotInternal,
  getCachedCommand,
} from '../engine/engine.ts'

export { verifySnapshot } from '../domain/snapshot.ts'

export function createEngineSnapshot(
  engine: TxnForgeEngine,
  commandId: unknown,
): CommandResult<{ walSequence: number; snapshotIndex: number; checksum: string }> {
  const cached = getCachedCommand(engine, commandId)
  if (cached) return cached as CommandResult<{ walSequence: number; snapshotIndex: number; checksum: string }>
  const snapshot = createSnapshotInternal(engine)
  const result: CommandResult<{ walSequence: number; snapshotIndex: number; checksum: string }> = {
    ok: true,
    data: {
      walSequence: snapshot.walSequence,
      snapshotIndex: engine.snapshots.length - 1,
      checksum: snapshot.checksum,
    },
  }
  cacheCommandIfValid(engine, commandId, result)
  return result
}
