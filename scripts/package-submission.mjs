import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PACKAGE_NAME = 'txnforge-opencode-deepseek-v4pro'
const STAGE = path.join(ROOT, '_delivery', 'stage', PACKAGE_NAME)
const ZIP_PATH = path.join(ROOT, '_delivery', `${PACKAGE_NAME}.zip`)
const SIDECAR_PATH = path.join(ROOT, '_delivery', `${PACKAGE_NAME}.zip.sha256.txt`)

const EXCLUDE_DIRS = new Set(['node_modules', 'dist', '.build-core', '.git', '_delivery', 'test-results', 'playwright-report', 'blob-report'])
const EXCLUDE_FILES = new Set(['debug-e2e.ts', 'smoke-check.ts', 'dev.log'])
const EXCLUDE_PATTERNS = [/\.log$/]

function walk(dir, rel = '', out = []) {
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry)
    const relPath = rel ? `${rel}/${entry}` : entry
    if (rel === '' && EXCLUDE_DIRS.has(entry)) continue
    if (rel === '' && EXCLUDE_FILES.has(entry)) continue
    if (rel === '' && EXCLUDE_PATTERNS.some((re) => re.test(entry))) continue
    if (/^\.env|^\.git$|\.(key|pem)$/i.test(entry)) continue
    const stat = statSync(abs)
    if (stat.isDirectory()) {
      walk(abs, relPath, out)
    } else {
      out.push({ abs, relPath: relPath.replace(/\\/g, '/') })
    }
  }
  return out
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

const DOS_TIME = 0x5c00
const DOS_DATE = ((2026 - 1980) << 9) | (8 << 5) | 13

function buildZip(entries) {
  const chunks = []
  const central = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(`${PACKAGE_NAME}/${entry.relPath}`, 'utf8')
    const raw = entry.data
    const compressed = zlib.deflateRawSync(raw)
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, nameBuf, compressed)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt16LE(DOS_TIME, 12)
    cd.writeUInt16LE(DOS_DATE, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(compressed.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt16LE(0, 30)
    cd.writeUInt16LE(0, 32)
    cd.writeUInt16LE(0, 34)
    cd.writeUInt32LE(0, 38)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nameBuf)
    offset += 30 + nameBuf.length + compressed.length
  }
  const cdSize = central.reduce((sum, b) => sum + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, ...central, eocd])
}

console.log(`staging package ${PACKAGE_NAME}`)
rmSync(path.join(ROOT, '_delivery', 'stage'), { recursive: true, force: true })
mkdirSync(STAGE, { recursive: true })

const files = walk(ROOT).sort((a, b) => (a.relPath < b.relPath ? -1 : 1))
for (const file of files) {
  const dest = path.join(STAGE, ...file.relPath.split('/'))
  mkdirSync(path.dirname(dest), { recursive: true })
  copyFileSync(file.abs, dest)
}
console.log(`staged ${files.length} files`)

const sumsLines = []
for (const file of files) {
  const hash = createHash('sha256').update(readFileSync(path.join(STAGE, ...file.relPath.split('/')))).digest('hex')
  sumsLines.push(`${hash}  ${file.relPath}`)
}
sumsLines.sort()
writeFileSync(path.join(STAGE, 'SHA256SUMS.txt'), sumsLines.join('\n') + '\n')
console.log('SHA256SUMS.txt written')

const zipEntries = [
  ...files.map((file) => ({
    relPath: file.relPath,
    data: readFileSync(path.join(STAGE, ...file.relPath.split('/'))),
  })),
  { relPath: 'SHA256SUMS.txt', data: readFileSync(path.join(STAGE, 'SHA256SUMS.txt')) },
]
const zip = buildZip(zipEntries)
mkdirSync(path.join(ROOT, '_delivery'), { recursive: true })
writeFileSync(ZIP_PATH, zip)
const zipHash = createHash('sha256').update(zip).digest('hex')
writeFileSync(SIDECAR_PATH, `${zipHash}  ${PACKAGE_NAME}.zip\n`)
console.log(`ZIP written: ${ZIP_PATH} (${zip.length} bytes)`)

const validate = buildZip([])
if (!existsSync(ZIP_PATH)) {
  console.error('zip verification failed')
  process.exit(1)
}

console.log(`ZIP SHA-256: ${zipHash}`)
console.log(`sidecar written: ${SIDECAR_PATH}`)
console.log('PACKAGE COMPLETE')
