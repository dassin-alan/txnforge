import type { VersionStore, ValueVersion } from '../domain/version.ts'
import {
  MAX_VALUE_LENGTH,
  compareKeysNatural,
  isPlainObject,
  validateKeyInput,
} from '../domain/version.ts'
import type { IsolationLevel, TransactionStatus, Transaction } from '../domain/transaction.ts'
import type { WalRecord } from '../domain/wal.ts'
import { verifyWalChecksum } from '../domain/wal.ts'
import type { EngineSnapshot } from '../domain/snapshot.ts'
import { verifySnapshot } from '../domain/snapshot.ts'

export interface TxnForgeFile {
  schemaVersion: '1.0'
  logicalClock: number
  nextTransactionId: number
  versionStore: VersionStore
  transactions: Transaction[]
  wal: WalRecord[]
  snapshots: EngineSnapshot[]
  processedCommands: Record<string, string>
  settings: { autoCheckpoint: boolean }
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] }

const WAL_TYPES = ['TX_BEGIN', 'TX_WRITE', 'TX_DELETE', 'TX_COMMIT', 'TX_ABORT', 'VACUUM']
const ISOLATIONS: IsolationLevel[] = ['snapshot', 'serializable']
const STATUSES: TransactionStatus[] = ['active', 'committed', 'aborted']

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

interface VersionStoreCheckResult {
  errors: string[]
}

function checkVersionStore(value: unknown, logicalClockValid: boolean, logicalClock: number, label: string): VersionStoreCheckResult {
  const errors: string[] = []
  if (!isPlainObject(value)) {
    errors.push(`${label}: versionStore must be a plain object`)
    return { errors }
  }
  const store = value as VersionStore
  for (const key of Object.keys(store)) {
    const keyCheck = validateKeyInput(key)
    if (!keyCheck.ok) {
      errors.push(`${label}: invalid key ${JSON.stringify(key)}`)
      continue
    }
    const versions = store[key]
    if (!Array.isArray(versions)) {
      errors.push(`${label}: key ${JSON.stringify(key)} versions must be an array`)
      continue
    }
    if (versions.length === 0) {
      errors.push(`${label}: key ${JSON.stringify(key)} has empty version list`)
      continue
    }
    let previousCommitTs = -1
    for (let i = 0; i < versions.length; i++) {
      const v = versions[i] as ValueVersion
      if (!isPlainObject(v)) {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] must be an object`)
        continue
      }
      if (v.key !== key) {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] has mismatched key ${JSON.stringify(v.key)}`)
      }
      if (v.value !== null && (typeof v.value !== 'string' || v.value.length > MAX_VALUE_LENGTH)) {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] has invalid value`)
      }
      if (!isPositiveInteger(v.commitTs)) {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] has invalid commitTs`)
      } else if (logicalClockValid && v.commitTs > logicalClock) {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] commitTs exceeds logicalClock`)
      }
      if (typeof v.txId !== 'string' || v.txId.length === 0) {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] has invalid txId`)
      }
      if (typeof v.deleted !== 'boolean') {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] has invalid deleted flag`)
      }
      if ((v.value === null) !== (v.deleted === true)) {
        errors.push(`${label}: key ${JSON.stringify(key)} version[${i}] value/deleted mismatch`)
      }
      if (isPositiveInteger(v.commitTs) && v.commitTs <= previousCommitTs) {
        errors.push(`${label}: key ${JSON.stringify(key)} version chain is not strictly ascending by commitTs`)
      }
      if (isPositiveInteger(v.commitTs)) previousCommitTs = v.commitTs
    }
  }
  return { errors }
}

export function validateTxnForgeFile(input: unknown): ValidationResult<TxnForgeFile> {
  const errors: string[] = []
  try {
    if (!isPlainObject(input)) {
      errors.push('root must be a plain object')
      return { ok: false, errors }
    }
    if (input.schemaVersion !== '1.0') {
      errors.push('schemaVersion must be exactly "1.0"')
    }
    const logicalClockValid = isNonNegativeInteger(input.logicalClock)
    if (!logicalClockValid) {
      errors.push('logicalClock must be a non-negative integer')
    }
    const logicalClock = logicalClockValid ? (input.logicalClock as number) : -1
    if (!isPositiveInteger(input.nextTransactionId)) {
      errors.push('nextTransactionId must be a positive integer')
    }

    errors.push(...checkVersionStore(input.versionStore, logicalClockValid, logicalClock, 'versionStore').errors)

    if (!Array.isArray(input.transactions)) {
      errors.push('transactions must be an array')
    } else {
      const seenTxIds = new Set<string>()
      input.transactions.forEach((tx, index) => {
        const label = `transactions[${index}]`
        if (!isPlainObject(tx)) {
          errors.push(`${label} must be an object`)
          return
        }
        if (typeof tx.id !== 'string' || tx.id.length === 0) {
          errors.push(`${label}.id must be a non-empty string`)
        } else if (seenTxIds.has(tx.id)) {
          errors.push(`${label}: duplicate transaction id ${JSON.stringify(tx.id)}`)
        } else {
          seenTxIds.add(tx.id)
        }
        if (!ISOLATIONS.includes(tx.isolation as IsolationLevel)) {
          errors.push(`${label}.isolation must be one of ${ISOLATIONS.join(',')}`)
        }
        if (!STATUSES.includes(tx.status as TransactionStatus)) {
          errors.push(`${label}.status must be one of ${STATUSES.join(',')}`)
        }
        if (!isNonNegativeInteger(tx.startTs)) {
          errors.push(`${label}.startTs must be a non-negative integer`)
        } else if (logicalClockValid && (tx.startTs as number) > logicalClock) {
          errors.push(`${label}.startTs exceeds logicalClock`)
        }
        if (tx.commitTs !== null && !isPositiveInteger(tx.commitTs)) {
          errors.push(`${label}.commitTs must be null or a positive integer`)
        }
        if (tx.status === 'committed' && !isPositiveInteger(tx.commitTs)) {
          errors.push(`${label}: committed transaction must have a commitTs`)
        }
        if (tx.abortReason !== null && typeof tx.abortReason !== 'string') {
          errors.push(`${label}.abortReason must be null or a string`)
        }
        if (!isPlainObject(tx.readSet)) {
          errors.push(`${label}.readSet must be a plain object`)
        } else {
          for (const [readKey, obs] of Object.entries(tx.readSet as Record<string, unknown>)) {
            if (!isPlainObject(obs)) {
              errors.push(`${label}.readSet[${JSON.stringify(readKey)}] must be an object`)
              continue
            }
            if (obs.key !== readKey) {
              errors.push(`${label}.readSet[${JSON.stringify(readKey)}].key mismatch`)
            }
            if (obs.observedCommitTs !== null && !isPositiveInteger(obs.observedCommitTs)) {
              errors.push(`${label}.readSet[${JSON.stringify(readKey)}].observedCommitTs invalid`)
            }
            if (typeof obs.existed !== 'boolean') {
              errors.push(`${label}.readSet[${JSON.stringify(readKey)}].existed must be boolean`)
            }
          }
        }
        if (!Array.isArray(tx.scanSet)) {
          errors.push(`${label}.scanSet must be an array`)
        } else {
          tx.scanSet.forEach((obs: unknown, scanIndex: number) => {
            const scanLabel = `${label}.scanSet[${scanIndex}]`
            if (!isPlainObject(obs)) {
              errors.push(`${scanLabel} must be an object`)
              return
            }
            if (typeof obs.prefix !== 'string') {
              errors.push(`${scanLabel}.prefix must be a string`)
            }
            if (!Array.isArray(obs.entries)) {
              errors.push(`${scanLabel}.entries must be an array`)
              return
            }
            let previousKey = ''
            obs.entries.forEach((entry: unknown, entryIndex: number) => {
              if (!isPlainObject(entry)) {
                errors.push(`${scanLabel}.entries[${entryIndex}] must be an object`)
                return
              }
              if (typeof entry.key !== 'string' || entry.key.length === 0) {
                errors.push(`${scanLabel}.entries[${entryIndex}].key invalid`)
              }
              if (!isNonNegativeInteger(entry.commitTs)) {
                errors.push(`${scanLabel}.entries[${entryIndex}].commitTs invalid`)
              }
              if (typeof entry.key === 'string' && previousKey !== '' && compareKeysNatural(previousKey, entry.key) >= 0) {
                errors.push(`${scanLabel}.entries are not sorted by natural key order`)
              }
              if (typeof entry.key === 'string') previousKey = entry.key
            })
          })
        }
        if (!isPlainObject(tx.writeSet)) {
          errors.push(`${label}.writeSet must be a plain object`)
        } else {
          for (const [writeKey, pending] of Object.entries(tx.writeSet as Record<string, unknown>)) {
            if (!isPlainObject(pending)) {
              errors.push(`${label}.writeSet[${JSON.stringify(writeKey)}] must be an object`)
              continue
            }
            if (pending.key !== writeKey) {
              errors.push(`${label}.writeSet[${JSON.stringify(writeKey)}].key mismatch`)
            }
            if (pending.value !== null && (typeof pending.value !== 'string' || pending.value.length > MAX_VALUE_LENGTH)) {
              errors.push(`${label}.writeSet[${JSON.stringify(writeKey)}].value invalid`)
            }
          }
        }
      })
    }

    if (!Array.isArray(input.wal)) {
      errors.push('wal must be an array')
    } else {
      // Recovery retains the records after its checkpoint. Only an exact
      // predecessor may anchor the tail. All snapshots are verified below.
      const first = input.wal[0]
      const offset = isPlainObject(first) && isPositiveInteger(first.sequence) ? first.sequence - 1 : 0
      let previousSequence = offset > 0 && Array.isArray(input.snapshots) &&
        input.snapshots.some(s => isPlainObject(s) && s.walSequence === offset) ? offset : 0
      input.wal.forEach((record, index) => {
        const label = `wal[${index}]`
        if (!isPlainObject(record)) {
          errors.push(`${label} must be an object`)
          return
        }
        if (!isPositiveInteger(record.sequence)) {
          errors.push(`${label}.sequence must be a positive integer`)
        } else if (record.sequence !== previousSequence + 1) {
          errors.push(`${label}: WAL sequence gap or duplicate (expected ${previousSequence + 1}, got ${record.sequence})`)
        }
        if (isPositiveInteger(record.sequence)) previousSequence = record.sequence
        if (!WAL_TYPES.includes(record.type as string)) {
          errors.push(`${label}.type is not a valid WAL record type`)
        }
        if (record.txId !== null && (typeof record.txId !== 'string' || record.txId.length === 0)) {
          errors.push(`${label}.txId must be null or a non-empty string`)
        }
        if (typeof record.checksum !== 'string' || record.checksum.length === 0) {
          errors.push(`${label}.checksum must be a non-empty string`)
        } else if (!verifyWalChecksum(record as unknown as WalRecord)) {
          errors.push(`${label}: checksum mismatch`)
        }
        const payload = record.payload
        if (!isPlainObject(payload)) {
          errors.push(`${label}.payload must be an object`)
          return
        }
        if (record.type === 'TX_WRITE') {
          if (typeof payload.key !== 'string' || !validateKeyInput(payload.key).ok) {
            errors.push(`${label}.payload.key invalid`)
          }
          if (typeof payload.value !== 'string' || payload.value.length > MAX_VALUE_LENGTH) {
            errors.push(`${label}.payload.value invalid`)
          }
        } else if (record.type === 'TX_DELETE') {
          if (typeof payload.key !== 'string' || !validateKeyInput(payload.key).ok) {
            errors.push(`${label}.payload.key invalid`)
          }
        } else if (record.type === 'TX_COMMIT') {
          if (typeof payload.commandId !== 'string' || payload.commandId.length === 0) {
            errors.push(`${label}.payload.commandId invalid`)
          }
          if (!isPositiveInteger(payload.commitTs)) {
            errors.push(`${label}.payload.commitTs invalid`)
          }
          if (!ISOLATIONS.includes(payload.isolation as IsolationLevel)) {
            errors.push(`${label}.payload.isolation invalid`)
          }
          if (!Array.isArray(payload.writes)) {
            errors.push(`${label}.payload.writes must be an array`)
          }
        } else if (record.type === 'TX_BEGIN') {
          if (!ISOLATIONS.includes(payload.isolation as IsolationLevel)) {
            errors.push(`${label}.payload.isolation invalid`)
          }
          if (!isNonNegativeInteger(payload.startTs)) {
            errors.push(`${label}.payload.startTs invalid`)
          }
        } else if (record.type === 'TX_ABORT') {
          if (typeof payload.reason !== 'string' || payload.reason.length === 0) {
            errors.push(`${label}.payload.reason invalid`)
          }
          if (typeof payload.result !== 'string') {
            errors.push(`${label}.payload.result invalid`)
          }
        } else if (record.type === 'VACUUM') {
          if (!isPositiveInteger(payload.safeHorizon)) {
            errors.push(`${label}.payload.safeHorizon invalid`)
          }
          if (typeof payload.result !== 'string') {
            errors.push(`${label}.payload.result invalid`)
          }
        }
      })
    }

    if (!Array.isArray(input.snapshots)) {
      errors.push('snapshots must be an array')
    } else {
      let previousWalSequence = -1
      const lastWalSequence = Array.isArray(input.wal) && input.wal.length > 0
        ? (input.wal[input.wal.length - 1] as { sequence?: unknown }).sequence
        : 0
      input.snapshots.forEach((snapshot, index) => {
        const label = `snapshots[${index}]`
        if (!isPlainObject(snapshot)) {
          errors.push(`${label} must be an object`)
          return
        }
        if (!isNonNegativeInteger(snapshot.walSequence)) {
          errors.push(`${label}.walSequence must be a non-negative integer`)
        } else if (isPositiveInteger(lastWalSequence) && (snapshot.walSequence as number) > lastWalSequence) {
          errors.push(`${label}.walSequence exceeds last WAL sequence`)
        } else if ((snapshot.walSequence as number) < previousWalSequence) {
          errors.push(`${label}: snapshots must be ordered by walSequence`)
        }
        if (isNonNegativeInteger(snapshot.walSequence)) previousWalSequence = snapshot.walSequence
        if (!isNonNegativeInteger(snapshot.logicalClock)) {
          errors.push(`${label}.logicalClock must be a non-negative integer`)
        }
        errors.push(...checkVersionStore(snapshot.versionStore, false, -1, `${label}.versionStore`).errors)
        if (!isPlainObject(snapshot.processedCommands)) {
          errors.push(`${label}.processedCommands must be a plain object`)
        } else {
          for (const [cmdId, serialized] of Object.entries(snapshot.processedCommands as Record<string, unknown>)) {
            if (typeof serialized !== 'string') {
              errors.push(`${label}.processedCommands[${JSON.stringify(cmdId)}] must be a string`)
            } else {
              try {
                JSON.parse(serialized)
              } catch {
                errors.push(`${label}.processedCommands[${JSON.stringify(cmdId)}] is not valid JSON`)
              }
            }
          }
        }
        if (!isPositiveInteger(snapshot.nextTransactionId)) {
          errors.push(`${label}.nextTransactionId must be a positive integer`)
        }
        if (!isPlainObject(snapshot.stats)) {
          errors.push(`${label}.stats must be an object`)
        } else {
          for (const field of ['committedCount', 'abortedCount', 'siCommittedCount', 'serializableCommittedCount', 'writeConflicts', 'readConflicts', 'phantomConflicts', 'vacuumCount', 'versionsReclaimed']) {
            if (!isNonNegativeInteger((snapshot.stats as Record<string, unknown>)[field])) {
              errors.push(`${label}.stats.${field} must be a non-negative integer`)
            }
          }
        }
        if (typeof snapshot.checksum !== 'string' || !verifySnapshot(snapshot as unknown as EngineSnapshot)) {
          errors.push(`${label}: checksum mismatch`)
        }
      })
    }

    if (!isPlainObject(input.processedCommands)) {
      errors.push('processedCommands must be a plain object')
    } else {
      for (const [cmdId, serialized] of Object.entries(input.processedCommands as Record<string, unknown>)) {
        if (typeof serialized !== 'string') {
          errors.push(`processedCommands[${JSON.stringify(cmdId)}] must be a string`)
        } else {
          try {
            JSON.parse(serialized)
          } catch {
            errors.push(`processedCommands[${JSON.stringify(cmdId)}] is not valid JSON`)
          }
        }
      }
    }

    if (!isPlainObject(input.settings) || typeof input.settings.autoCheckpoint !== 'boolean') {
      errors.push('settings.autoCheckpoint must be a boolean')
    }
  } catch (error) {
    errors.push(`unexpected validation error: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: input as unknown as TxnForgeFile }
}
