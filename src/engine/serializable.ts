import type { TxnForgeEngine } from './engine.ts'
import type { Transaction } from '../domain/transaction.ts'
import { latestVersion } from '../domain/version.ts'

export type SerializableValidation =
  | { error: null }
  | { error: 'READ_CONFLICT'; details: string[] }
  | { error: 'PHANTOM_CONFLICT'; details: string[] }

export function validateSerializableReads(engine: TxnForgeEngine, tx: Transaction): SerializableValidation {
  for (const key of Object.keys(tx.readSet)) {
    if (key in tx.writeSet) continue
    const obs = tx.readSet[key]
    const latest = latestVersion(engine.versionStore, key)
    if (obs.existed) {
      if (!latest) {
        return { error: 'READ_CONFLICT', details: [`key=${key}: observed committed version vanished`] }
      }
      if (latest.commitTs !== obs.observedCommitTs) {
        return {
          error: 'READ_CONFLICT',
          details: [`key=${key}: observed commitTs=${obs.observedCommitTs} now=${latest.commitTs}`],
        }
      }
    } else {
      if (latest && latest.commitTs > tx.startTs) {
        return {
          error: 'READ_CONFLICT',
          details: [`key=${key}: was absent at startTs=${tx.startTs}, now committed @${latest.commitTs}`],
        }
      }
    }
  }
  for (const scan of tx.scanSet) {
    const current = new Map<string, number>()
    for (const key of Object.keys(engine.versionStore)) {
      if (!key.startsWith(scan.prefix)) continue
      const latest = latestVersion(engine.versionStore, key)
      if (latest && !latest.deleted) current.set(key, latest.commitTs)
    }
    for (const entry of scan.entries) {
      if (entry.key in tx.writeSet) continue
      if (entry.commitTs === 0) continue
      const currentTs = current.get(entry.key)
      if (currentTs === undefined) {
        return { error: 'PHANTOM_CONFLICT', details: [`scan("${scan.prefix}"): key=${entry.key} disappeared`] }
      }
      if (currentTs !== entry.commitTs) {
        return {
          error: 'PHANTOM_CONFLICT',
          details: [`scan("${scan.prefix}"): key=${entry.key} observed@${entry.commitTs} now@${currentTs}`],
        }
      }
    }
    for (const [key, currentTs] of current) {
      if (key in tx.writeSet) continue
      const observed = scan.entries.some((e) => e.key === key)
      if (!observed) {
        return { error: 'PHANTOM_CONFLICT', details: [`scan("${scan.prefix}"): new key=${key} @${currentTs}`] }
      }
    }
  }
  return { error: null }
}
