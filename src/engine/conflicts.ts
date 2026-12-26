import type { TxnForgeEngine } from './engine.ts'
import type { Transaction } from '../domain/transaction.ts'
import { latestVersion } from '../domain/version.ts'

export function validateWriteConflicts(engine: TxnForgeEngine, tx: Transaction): string[] {
  const conflicts: string[] = []
  for (const key of Object.keys(tx.writeSet)) {
    const latest = latestVersion(engine.versionStore, key)
    if (latest && latest.commitTs > tx.startTs) {
      conflicts.push(key)
    }
  }
  return conflicts
}
