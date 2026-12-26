export type Key = string
export type Value = string

export const MAX_KEY_LENGTH = 128
export const MAX_VALUE_LENGTH = 4096

export interface ValueVersion {
  key: string
  value: string | null
  commitTs: number
  txId: string
  deleted: boolean
}

export type VersionStore = Record<Key, ValueVersion[]>

const SHA256_K: number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLength = bytes.length * 8
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const buffer = new ArrayBuffer(paddedLength)
  const data = new Uint8Array(buffer)
  data.set(bytes)
  data[bytes.length] = 0x80
  const view = new DataView(buffer)
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false)
  view.setUint32(paddedLength - 4, bitLength >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let off = 0; off < paddedLength; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(off + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (s0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  const hex = (x: number): string => x.toString(16).padStart(8, '0')
  return hex(h0) + hex(h1) + hex(h2) + hex(h3) + hex(h4) + hex(h5) + hex(h6) + hex(h7)
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(value)
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateKeyInput(input: unknown): { ok: true; key: string } | { ok: false; error: string } {
  if (typeof input !== 'string') return { ok: false, error: 'INVALID_KEY' }
  if (input.length < 1 || input.length > MAX_KEY_LENGTH) return { ok: false, error: 'INVALID_KEY' }
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i)
    if (c < 32 || c === 127) return { ok: false, error: 'INVALID_KEY' }
  }
  return { ok: true, key: input }
}

export function validateValueInput(input: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof input !== 'string') return { ok: false, error: 'INVALID_VALUE' }
  if (input.length > MAX_VALUE_LENGTH) return { ok: false, error: 'INVALID_VALUE' }
  return { ok: true, value: input }
}

export function compareKeysNatural(a: string, b: string): number {
  const tokensA = a.match(/\d+|\D+/g) ?? []
  const tokensB = b.match(/\d+|\D+/g) ?? []
  const len = Math.max(tokensA.length, tokensB.length)
  for (let i = 0; i < len; i++) {
    const ta = tokensA[i]
    const tb = tokensB[i]
    if (ta === undefined) return -1
    if (tb === undefined) return 1
    const na = /^\d+$/.test(ta)
    const nb = /^\d+$/.test(tb)
    if (na && nb) {
      const x = Number(ta)
      const y = Number(tb)
      if (x !== y) return x < y ? -1 : 1
    } else if (na !== nb) {
      return ta < tb ? -1 : 1
    } else if (ta !== tb) {
      return ta < tb ? -1 : 1
    }
  }
  if (a === b) return 0
  return a < b ? -1 : 1
}

export function sortKeysNatural(keys: string[]): string[] {
  return [...keys].sort(compareKeysNatural)
}

export function readVisibleVersion(store: VersionStore, key: string, snapshotTs: number): ValueVersion | null {
  const versions = store[key]
  if (!versions || versions.length === 0) return null
  for (let i = versions.length - 1; i >= 0; i--) {
    if (versions[i].commitTs <= snapshotTs) {
      if (versions[i].deleted) return null
      return versions[i]
    }
  }
  return null
}

export function latestVersion(store: VersionStore, key: string): ValueVersion | null {
  const versions = store[key]
  if (!versions || versions.length === 0) return null
  return versions[versions.length - 1]
}

export function getVersionHistory(store: VersionStore, key: string): ValueVersion[] {
  const versions = store[key]
  if (!versions) return []
  return versions.map((v) => ({ ...v }))
}

export function scanVisiblePrefix(
  store: VersionStore,
  prefix: string,
  snapshotTs: number,
): Array<{ key: string; value: string }> {
  return scanVisiblePrefixDetailed(store, prefix, snapshotTs).map((e) => ({ key: e.key, value: e.value }))
}

export function scanVisiblePrefixDetailed(
  store: VersionStore,
  prefix: string,
  snapshotTs: number,
): Array<{ key: string; value: string; commitTs: number }> {
  const out: Array<{ key: string; value: string; commitTs: number }> = []
  for (const key of Object.keys(store)) {
    if (!key.startsWith(prefix)) continue
    const visible = readVisibleVersion(store, key, snapshotTs)
    if (visible && visible.value !== null) out.push({ key, value: visible.value, commitTs: visible.commitTs })
  }
  out.sort((a, b) => compareKeysNatural(a.key, b.key))
  return out
}

export function cloneVersionStore(store: VersionStore): VersionStore {
  return deepClone(store)
}

export function sortedStoreKeys(store: VersionStore): string[] {
  return sortKeysNatural(Object.keys(store))
}

export function countVersions(store: VersionStore): number {
  let total = 0
  for (const key of Object.keys(store)) {
    total += store[key].length
  }
  return total
}
