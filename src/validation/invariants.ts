import type { TxnForgeEngine } from '../engine/engine.ts'
import { verifySnapshot } from '../domain/snapshot.ts'
import type { TxCommitPayload } from '../domain/wal.ts'
import { verifyWalChecksum } from '../domain/wal.ts'
import { validateKeyInput } from '../domain/version.ts'

export interface InvariantReport {
  ok: boolean
  issues: string[]
}

export function checkEngineInvariants(engine: TxnForgeEngine): InvariantReport {
  const issues: string[] = []

  for (const key of Object.keys(engine.versionStore)) {
    if (!validateKeyInput(key).ok) {
      issues.push(`invalid key in version store: ${JSON.stringify(key)}`)
      continue
    }
    const versions = engine.versionStore[key]
    let previous = -1
    for (let i = 0; i < versions.length; i++) {
      const version = versions[i]
      if (version.commitTs <= previous) {
        issues.push(`key=${key}: version chain not strictly ascending at index ${i}`)
      }
      previous = version.commitTs
      if (version.commitTs > engine.logicalClock) {
        issues.push(`key=${key}: commitTs=${version.commitTs} exceeds logicalClock=${engine.logicalClock}`)
      }
      if ((version.value === null) !== (version.deleted === true)) {
        issues.push(`key=${key}: value/deleted mismatch at commitTs=${version.commitTs}`)
      }
      const tx = engine.transactions[version.txId]
      if (tx && tx.status === 'committed' && tx.commitTs === version.commitTs) {
        continue
      }
      // Recovery deliberately discards the volatile transaction table. For
      // full logs, the TX_COMMIT and exact key/value are still required below.
      if (!tx && engine.lastRecoverySource !== 'fresh') {
        continue
      }
      issues.push(`key=${key}: version txId=${version.txId} not backed by a valid committed transaction`)
    }
  }

  for (const tx of Object.values(engine.transactions)) {
    if (!/^tx-\d+$/.test(tx.id)) {
      issues.push(`transaction id not in engine format: ${tx.id}`)
    }
    if (tx.status !== 'active' && tx.status !== 'committed' && tx.status !== 'aborted') {
      issues.push(`tx=${tx.id}: invalid status ${tx.status}`)
    }
    if (tx.startTs > engine.logicalClock) {
      issues.push(`tx=${tx.id}: startTs=${tx.startTs} exceeds logicalClock=${engine.logicalClock}`)
    }
    if (tx.status === 'committed') {
      if (tx.commitTs === null || tx.commitTs <= 0 || tx.commitTs > engine.logicalClock) {
        issues.push(`tx=${tx.id}: committed but invalid commitTs`)
      }
      if (tx.abortReason !== null) {
        issues.push(`tx=${tx.id}: committed transaction carries abortReason`)
      }
    }
    if (tx.status === 'aborted' && tx.abortReason === null) {
      issues.push(`tx=${tx.id}: aborted without abortReason`)
    }
    if (tx.status === 'active' && tx.commitTs !== null) {
      issues.push(`tx=${tx.id}: active transaction carries commitTs`)
    }
  }

  let previousSequence: number | null = null
  for (const record of engine.wal) {
    if (previousSequence !== null && record.sequence !== previousSequence + 1) {
      issues.push(`WAL sequence gap at ${record.sequence} (expected ${previousSequence + 1})`)
    }
    previousSequence = record.sequence
    if (!verifyWalChecksum(record)) {
      issues.push(`WAL record ${record.sequence}: checksum mismatch`)
    }
  }
  if (engine.wal.length > 0 && engine.walSequence !== engine.wal[engine.wal.length - 1].sequence) {
    issues.push(`walSequence=${engine.walSequence} does not match last WAL record`)
  }
  if (engine.wal.length === 0) {
    const expected = engine.snapshots.length > 0 ? engine.snapshots[engine.snapshots.length - 1].walSequence : 0
    if (engine.walSequence !== expected) {
      issues.push(`walSequence=${engine.walSequence} inconsistent with empty WAL (expected ${expected})`)
    }
  }
  if (engine.lastRecoverySource === 'fresh' || engine.lastRecoverySource === 'import') {
    if (engine.wal.length > 0 && engine.wal[0].sequence !== 1) {
      issues.push('fresh engine WAL must start at sequence 1')
    }
  }

  for (const snapshot of engine.snapshots) {
    if (!verifySnapshot(snapshot)) {
      issues.push(`snapshot@${snapshot.walSequence}: checksum mismatch`)
    }
  }

  const commitRecords = new Map<string, Map<number, TxCommitPayload>>()
  for (const record of engine.wal) {
    if (record.type !== 'TX_COMMIT') continue
    const payload = record.payload as TxCommitPayload
    let byTs = commitRecords.get(payload.txId)
    if (!byTs) {
      byTs = new Map()
      commitRecords.set(payload.txId, byTs)
    }
    byTs.set(payload.commitTs, payload)
  }
  if (engine.lastRecoverySource !== 'snapshot') {
    for (const key of Object.keys(engine.versionStore)) {
      for (const version of engine.versionStore[key]) {
        const byTs = commitRecords.get(version.txId)
        if (!byTs || !byTs.get(version.commitTs)) {
          issues.push(`key=${key}: version commitTs=${version.commitTs} txId=${version.txId} has no matching WAL TX_COMMIT`)
          continue
        }
        const payload = byTs.get(version.commitTs) as TxCommitPayload
        const write = payload.writes.find((w) => w.key === key)
        if (!write || write.value !== version.value) {
          issues.push(`key=${key}: version commitTs=${version.commitTs} does not match TX_COMMIT payload`)
        }
      }
    }
    for (const tx of Object.values(engine.transactions)) {
      if (tx.status !== 'committed') continue
      const byTs = commitRecords.get(tx.id)
      if (!byTs || tx.commitTs === null || !byTs.get(tx.commitTs)) {
        issues.push(`tx=${tx.id}: committed transaction has no matching WAL TX_COMMIT`)
      }
    }
  }

  for (const field of ['committedCount', 'abortedCount', 'siCommittedCount', 'serializableCommittedCount', 'writeConflicts', 'readConflicts', 'phantomConflicts', 'vacuumCount', 'versionsReclaimed']) {
    const value = (engine.stats as unknown as Record<string, unknown>)[field]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      issues.push(`stats.${field} is not a non-negative integer`)
    }
  }

  let maxTxNumber = 0
  for (const id of Object.keys(engine.transactions)) {
    const match = /^tx-(\d+)$/.exec(id)
    if (match) maxTxNumber = Math.max(maxTxNumber, Number(match[1]))
  }
  if (engine.nextTransactionId <= maxTxNumber) {
    issues.push(`nextTransactionId=${engine.nextTransactionId} does not exceed max transaction id ${maxTxNumber}`)
  }

  for (const serialized of Object.values(engine.processedCommands)) {
    try {
      JSON.parse(serialized)
    } catch {
      issues.push('processedCommands contains invalid JSON')
    }
  }

  return { ok: issues.length === 0, issues }
}
