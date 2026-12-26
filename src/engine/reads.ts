import type { TxnForgeEngine, CommandResult } from './engine.ts'
import { compareKeysNatural, readVisibleVersion, scanVisiblePrefixDetailed } from '../domain/version.ts'

export function readValue(
  engine: TxnForgeEngine,
  txId: string,
  key: string,
): CommandResult<{ key: string; value: string | null }> {
  const tx = engine.transactions[txId]
  if (!tx) return { ok: false, error: 'TX_NOT_FOUND' }
  if (tx.status !== 'active') return { ok: false, error: 'TX_NOT_ACTIVE' }
  const own = tx.writeSet[key]
  if (own) return { ok: true, data: { key, value: own.value } }
  const visible = readVisibleVersion(engine.versionStore, key, tx.startTs)
  tx.readSet[key] = {
    key,
    observedCommitTs: visible ? visible.commitTs : null,
    existed: visible !== null,
  }
  return { ok: true, data: { key, value: visible ? visible.value : null } }
}

export function scanPrefix(
  engine: TxnForgeEngine,
  txId: string,
  prefix: string,
): CommandResult<Array<{ key: string; value: string }>> {
  const tx = engine.transactions[txId]
  if (!tx) return { ok: false, error: 'TX_NOT_FOUND' }
  if (tx.status !== 'active') return { ok: false, error: 'TX_NOT_ACTIVE' }
  const merged = new Map<string, { value: string; commitTs: number }>()
  for (const entry of scanVisiblePrefixDetailed(engine.versionStore, prefix, tx.startTs)) {
    merged.set(entry.key, { value: entry.value, commitTs: entry.commitTs })
  }
  for (const key of Object.keys(tx.writeSet)) {
    if (!key.startsWith(prefix)) continue
    const pending = tx.writeSet[key]
    if (pending.value === null) {
      merged.delete(key)
    } else {
      merged.set(key, { value: pending.value, commitTs: 0 })
    }
  }
  const result: Array<{ key: string; value: string }> = []
  const entries: Array<{ key: string; commitTs: number }> = []
  for (const [key, entry] of merged) {
    result.push({ key, value: entry.value })
    entries.push({ key, commitTs: entry.commitTs })
  }
  result.sort((a, b) => compareKeysNatural(a.key, b.key))
  entries.sort((a, b) => compareKeysNatural(a.key, b.key))
  tx.scanSet = tx.scanSet.filter((o) => o.prefix !== prefix)
  tx.scanSet.push({ prefix, entries })
  return { ok: true, data: result }
}
