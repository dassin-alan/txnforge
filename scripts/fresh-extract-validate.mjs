import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PACKAGE_NAME = 'txnforge-opencode-deepseek-v4pro'
const ZIP_PATH = path.join(ROOT, '_delivery', `${PACKAGE_NAME}.zip`)
const LOG_PATH = path.join(ROOT, '_delivery', `${PACKAGE_NAME}.package-validation.log`)
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'

const logLines = []
let exitCode = 0

function log(line) {
  logLines.push(line)
  console.log(line)
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function parseZip(data) {
  const eocdOffset = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocdOffset < 0) throw new Error('EOCD not found')
  const eocd = data.subarray(eocdOffset)
  const entryCount = eocd.readUInt16LE(10)
  const cdOffset = eocd.readUInt32LE(16)
  const entries = []
  let pos = cdOffset
  for (let i = 0; i < entryCount; i++) {
    if (data.readUInt32LE(pos) !== 0x02014b50) throw new Error(`bad central directory signature at entry ${i}`)
    const method = data.readUInt16LE(pos + 10)
    const compSize = data.readUInt32LE(pos + 20)
    const uncompSize = data.readUInt32LE(pos + 24)
    const nameLen = data.readUInt16LE(pos + 28)
    const extraLen = data.readUInt16LE(pos + 30)
    const commentLen = data.readUInt16LE(pos + 32)
    const localOffset = data.readUInt32LE(pos + 42)
    const name = data.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    entries.push({ name, method, compSize, uncompSize, localOffset })
    pos += 46 + nameLen + extraLen + commentLen
  }
  const files = new Map()
  for (const entry of entries) {
    const local = data.subarray(entry.localOffset)
    if (local.readUInt32LE(0) !== 0x04034b50) throw new Error(`bad local header for ${entry.name}`)
    const lNameLen = local.readUInt16LE(26)
    const lExtraLen = local.readUInt16LE(28)
    const contentStart = entry.localOffset + 30 + lNameLen + lExtraLen
    const raw = data.subarray(contentStart, contentStart + entry.compSize)
    let content
    if (entry.method === 8) content = zlib.inflateRawSync(raw)
    else if (entry.method === 0) content = raw
    else throw new Error(`unsupported compression method ${entry.method} for ${entry.name}`)
    if (content.length !== entry.uncompSize) throw new Error(`size mismatch for ${entry.name}`)
    files.set(entry.name, content)
  }
  return files
}

log(`=== Fresh Extraction Validation — ${PACKAGE_NAME} ===`)
log(`time: ${new Date().toISOString()}`)

if (!existsSync(ZIP_PATH)) {
  log('FAIL: zip not found')
  writeFileSync(LOG_PATH, logLines.join('\n') + '\n')
  process.exit(1)
}

const zipData = readFileSync(ZIP_PATH)
const zipHash = sha256(zipData)
log(`zip sha256: ${zipHash}`)
const sidecarPath = `${ZIP_PATH}.sha256.txt`
if (existsSync(sidecarPath)) {
  const sidecar = readFileSync(sidecarPath, 'utf8').trim()
  log(`sidecar content: ${sidecar}`)
  if (sidecar.split(/\s+/)[0] !== zipHash) {
    log('FAIL: sidecar hash does not match zip')
    exitCode = 1
  } else {
    log('sidecar hash matches')
  }
} else {
  log('WARN: sidecar missing')
}

let files
try {
  files = parseZip(zipData)
} catch (error) {
  log(`FAIL: cannot parse zip: ${error.message}`)
  writeFileSync(LOG_PATH, logLines.join('\n') + '\n')
  process.exit(1)
}

const entryNames = [...files.keys()]
log(`zip entries: ${entryNames.length}`)
const roots = new Set(entryNames.map((e) => e.split('/')[0]))
if (roots.size !== 1 || !roots.has(PACKAGE_NAME)) {
  log(`FAIL: expected single root ${PACKAGE_NAME}, got ${[...roots].join(',')}`)
  exitCode = 1
} else {
  log(`single root confirmed: ${PACKAGE_NAME}`)
}
if (entryNames.some((e) => e.includes('\\'))) {
  log('FAIL: Windows-style separators found in zip')
  exitCode = 1
} else {
  log('all entries use forward slashes')
}
for (const entry of entryNames) {
  const lower = entry.toLowerCase()
  const segments = lower.split('/')
  const forbidden = segments.some((s) => ['node_modules', 'dist', '.git', '.env', 'test-results', 'playwright-report', 'blob-report', 'trace', 'video', 'credentials'].includes(s))
  if (forbidden) {
    log(`FAIL: forbidden entry in zip: ${entry}`)
    exitCode = 1
  }
  if (lower.endsWith('.log') && !lower.startsWith(`${PACKAGE_NAME}/evidence`)) {
    log(`FAIL: stray log in zip: ${entry}`)
    exitCode = 1
  }
}

const sumsEntry = entryNames.find((e) => e === `${PACKAGE_NAME}/SHA256SUMS.txt`)
if (!sumsEntry) {
  log('FAIL: SHA256SUMS.txt missing from zip')
  exitCode = 1
} else {
  const sums = files.get(sumsEntry).toString('utf8').split('\n').filter((l) => l.trim().length > 0)
  let mismatches = 0
  for (const line of sums) {
    const [expected, relPath] = line.split(/\s+/)
    const entryName = `${PACKAGE_NAME}/${relPath}`
    const content = files.get(entryName)
    if (!content) {
      log(`FAIL: SHA256SUMS entry missing from zip: ${relPath}`)
      mismatches += 1
      continue
    }
    const actual = sha256(content)
    if (actual !== expected) {
      log(`FAIL: SHA256SUMS mismatch: ${relPath}`)
      mismatches += 1
    }
  }
  if (mismatches === 0) log(`SHA256SUMS verified: ${sums.length} entries all match`)
  else exitCode = 1
}

let extractDir = null
for (let i = 1; i < 100; i++) {
  const candidate = path.join(ROOT, '_delivery', `fresh-extract-${i}`)
  if (!existsSync(candidate)) {
    extractDir = candidate
    break
  }
}
if (!extractDir) {
  log('FAIL: cannot allocate fresh extract dir')
  writeFileSync(LOG_PATH, logLines.join('\n') + '\n')
  process.exit(1)
}
mkdirSync(extractDir, { recursive: true })
for (const [name, content] of files) {
  const dest = path.join(extractDir, name)
  mkdirSync(path.dirname(dest), { recursive: true })
  writeFileSync(dest, content)
}
const workDir = path.join(extractDir, PACKAGE_NAME)
log(`extracted to ${workDir}`)

function runStep(name, args) {
  log(`\n--- ${name} ---`)
  const res = spawnSync(NPM, args, {
    cwd: workDir,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    shell: process.platform === 'win32',
  })
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
  log(output.slice(-60000))
  log(`--- ${name} exit: ${res.status} ---`)
  return res.status === 0
}

let ok = true
ok = runStep('npm install', ['install', '--prefer-offline', '--no-audit', '--no-fund']) && ok
spawnSync(NPM, ['approve-scripts', 'esbuild'], { cwd: workDir, encoding: 'utf8', stdio: 'ignore', shell: process.platform === 'win32' })
spawnSync(NPM, ['rebuild', 'esbuild'], { cwd: workDir, encoding: 'utf8', stdio: 'ignore', shell: process.platform === 'win32' })

function runAuditWithRetry(attempts) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    log(`\n--- npm audit (attempt ${attempt}/${attempts}) ---`)
    const res = spawnSync(NPM, ['audit', '--audit-level=low'], {
      cwd: workDir,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      shell: process.platform === 'win32',
    })
    const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
    log(output.slice(-20000))
    log(`--- npm audit attempt ${attempt} exit: ${res.status} ---`)
    if (res.status === 0) return true
    if (attempt < attempts) log('audit failed (network or other), retrying...')
  }
  return false
}
ok = runAuditWithRetry(3) && ok
ok = runStep('npm run typecheck', ['run', 'typecheck']) && ok
ok = runStep('npm test', ['test']) && ok
ok = runStep('npm run build', ['run', 'build']) && ok
ok = runStep('npm run test:e2e', ['run', 'test:e2e']) && ok
ok = runStep('npm run verify:benchmark', ['run', 'verify:benchmark']) && ok

if (!ok) exitCode = 1
log(`\n=== FRESH VALIDATION ${exitCode === 0 ? 'PASSED' : 'FAILED'} ===`)
writeFileSync(LOG_PATH, logLines.join('\n') + '\n')
console.log(`validation log written: ${LOG_PATH}`)
process.exit(exitCode)
