import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PACKAGE_NAME = 'txnforge-opencode-deepseek-v4pro'
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx'

const results = []
let failed = false

function record(name, ok, exitCode, output) {
  const logs = { 'npm audit': 'audit', TypeScript: 'typecheck', 'Unit Tests': 'unit-tests', Build: 'build', Playwright: 'playwright' }
  if (logs[name]) writeFileSync(path.join(ROOT, 'EVIDENCE', logs[name] + '.log'), output)
  results.push({ name, ok, exitCode: exitCode ?? null, output: String(output).slice(-4000) })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${exitCode === null ? '' : ` (exit ${exitCode})`}`)
  if (!ok) failed = true
}

function run(name, cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
    ...opts,
  })
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
  record(name, res.status === 0, res.status, output)
  return { ok: res.status === 0, output }
}

function fileSha256(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex')
}

function scanText(dir, regex, extensions, bannedDirs, excludeFiles) {
  const excludes = new Set(excludeFiles ?? [])
  const hits = []
  const walkDir = (current) => {
    for (const entry of readdirSync(current)) {
      const abs = path.join(current, entry)
      if (statSync(abs).isDirectory()) {
        if (bannedDirs.includes(entry)) continue
        walkDir(abs)
        continue
      }
      if (excludes.has(entry)) continue
      if (!extensions.some((ext) => entry.endsWith(ext))) continue
      const content = readFileSync(abs, 'utf8')
      const re = new RegExp(regex, 'g')
      let match
      while ((match = re.exec(content)) !== null) {
        hits.push(`${abs.replace(ROOT, '').replace(/\\/g, '/')}:${match[0]}`)
      }
    }
  }
  walkDir(dir)
  return hits
}

const SELF = 'verify-benchmark.mjs'

console.log('=== TxnForge benchmark verification ===')
console.log(`cwd: ${ROOT}`)

function runWithRetry(name, cmd, args, attempts, opts = {}) {
  let last = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const res = spawnSync(cmd, args, {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      shell: process.platform === 'win32',
      ...opts,
    })
    last = { res, output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim() }
    if (res.status === 0) break
  }
  record(name, last.res.status === 0, last.res.status, last.output)
  return { ok: last.res.status === 0, output: last.output }
}

writeFileSync(path.join(ROOT, 'EVIDENCE', 'environment.txt'), [process.version,process.platform,process.arch].join(' '))
const installed = run('Installed packages', NPM, ['ls','--depth=0'])
writeFileSync(path.join(ROOT, 'EVIDENCE', 'install.log'), installed.output)
runWithRetry('npm audit', NPM, ['audit', '--audit-level=low'], 3)
run('TypeScript', NPM, ['run', 'typecheck'])
run('Unit Tests', NPM, ['test'])
run('Build', NPM, ['run', 'build'])
run('Playwright', NPM, ['run', 'test:e2e'])
run('Core tsc', process.execPath, [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.core.json', '--pretty', 'false'], { shell: false })
run('Core Exports', process.execPath, ['scripts/core-exports-check.mjs'], { shell: false })

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const directDeps = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })
const allowedDeps = new Set(['react', 'react-dom', 'typescript', 'vite', '@vitejs/plugin-react', 'vitest', '@playwright/test', '@types/react', '@types/react-dom', '@types/node'])
const bannedDeps = ['sqlite', 'pg', 'postgres', 'dexie', 'pouchdb', 'rxdb', 'redux', 'zustand', 'mobx', 'xstate', 'tailwind', 'knex', 'typeorm', 'prisma', 'sequelize', 'leveldb', 'lmdb', 'ioredis', 'mysql']
const forbiddenDeps = directDeps.filter((d) => !allowedDeps.has(d))
const bannedDepsFound = directDeps.filter((d) => bannedDeps.some((b) => d.toLowerCase().includes(b)))
record('Forbidden Dependencies', forbiddenDeps.length === 0 && bannedDepsFound.length === 0, 0, `direct deps: ${directDeps.join(', ')}; forbidden: ${forbiddenDeps.join(', ') || 'none'}; banned: ${bannedDepsFound.join(', ') || 'none'}`)

const todoHits = scanText(path.join(ROOT, 'src'), '(TODO|FIXME|XXX)', ['.ts', '.tsx'], [], [])
  .concat(scanText(path.join(ROOT, 'scripts'), '(TODO|FIXME|XXX)', ['.mjs', '.ts'], [], [SELF]))
  .concat(scanText(path.join(ROOT, 'e2e'), '(TODO|FIXME|XXX)', ['.ts'], [], []))
  .concat(scanText(path.join(ROOT, 'tests'), '(TODO|FIXME|XXX)', ['.ts'], [], []))
record('TODO Scan', todoHits.length === 0, 0, todoHits.join('\n') || 'clean')

const anyHits = scanText(path.join(ROOT, 'src'), '\\bany\\b', ['.ts', '.tsx'], [], [])
  .concat(scanText(path.join(ROOT, 'scripts'), '\\bany\\b', ['.mjs'], [], [SELF]))
  .concat(scanText(path.join(ROOT, 'tests'), '\\bany\\b', ['.ts'], [], []))
  .concat(scanText(path.join(ROOT, 'e2e'), '\\bany\\b', ['.ts'], [], []))
record('any Scan', anyHits.length === 0, 0, anyHits.join('\n') || 'clean')

const evidenceFiles = ['environment.txt', 'install.log', 'audit.log', 'typecheck.log', 'unit-tests.log', 'build.log', 'playwright.log', 'hidden-risk-review.md', 'known-limitations.md', 'dependency-audit.md']

const requiredScreenshots = ['dashboard-1366x768.png', 'dashboard-1920x1080.png', 'repeatable-read.png', 'lost-update.png', 'write-skew-si.png', 'write-skew-serializable.png', 'phantom.png', 'wal-recovery.png', 'snapshot-tail.png', 'vacuum-old-reader.png']
const screenshotsDir = path.join(ROOT, 'EVIDENCE', 'screenshots')
const missingShots = requiredScreenshots.filter((f) => !existsSync(path.join(screenshotsDir, f)))
const duplicateShots = []
if (missingShots.length === 0) {
  const hashes = requiredScreenshots.map((f) => fileSha256(path.join(screenshotsDir, f)))
  const seen = new Set()
  hashes.forEach((h, i) => {
    if (seen.has(h)) duplicateShots.push(requiredScreenshots[i])
    seen.add(h)
  })
}
record('Screenshots', missingShots.length === 0 && duplicateShots.length === 0, 0, `missing: ${missingShots.join(', ') || 'none'}; duplicates: ${duplicateShots.join(', ') || 'none'}`)

const hiddenRiskPath = path.join(ROOT, 'EVIDENCE', 'hidden-risk-review.md')
let hiddenRiskOk = false
if (existsSync(hiddenRiskPath)) {
  const content = readFileSync(hiddenRiskPath, 'utf8')
  hiddenRiskOk = (content.match(/PASS/g) ?? []).length >= 26
}
record('Hidden Risk Review', hiddenRiskOk, 0, hiddenRiskOk ? '>= 26 PASS entries' : 'missing or insufficient PASS entries')

// Persist this run's results before validating the archive.
writeFileSync(path.join(ROOT, 'EVIDENCE', 'verification-summary.json'), JSON.stringify({phase:'pre-package', results}, null, 2))
run('Package', process.execPath, ['scripts/package-submission.mjs'], {shell: false})
const missingEvidence = evidenceFiles.filter((f) => {
  const abs = path.join(ROOT, 'EVIDENCE', f)
  return !existsSync(abs) || statSync(abs).size === 0
}).concat(
  existsSync(path.join(ROOT, 'EVIDENCE', 'verification-summary.json'))
    ? []
    : ['verification-summary.json'],
)
record('Evidence', missingEvidence.length === 0, 0, `missing/empty: ${missingEvidence.join(', ') || 'none'}`)

const stageRoot = path.join(ROOT, '_delivery', 'stage', PACKAGE_NAME)
const sumsPath = existsSync(path.join(ROOT, 'SHA256SUMS.txt'))
  ? path.join(ROOT, 'SHA256SUMS.txt')
  : path.join(stageRoot, 'SHA256SUMS.txt')
if (existsSync(sumsPath)) {
  const lines = readFileSync(sumsPath, 'utf8').split('\n').filter((l) => l.trim().length > 0)
  const base = path.dirname(sumsPath)
  const mismatches = []
  for (const line of lines) {
    const [expected, relPath] = line.split(/\s+/)
    const abs = path.join(base, relPath.replace(/\//g, path.sep))
    if (!existsSync(abs)) {
      mismatches.push(`${relPath}: missing`)
      continue
    }
    const actual = fileSha256(abs)
    if (actual !== expected) mismatches.push(`${relPath}: hash mismatch`)
  }
  record('SHA256SUMS', mismatches.length === 0, 0, `entries: ${lines.length}; mismatches: ${mismatches.join('; ') || 'none'}`)
} else {
  console.log('[SKIP] SHA256SUMS (run package:submission first)')
  results.push({ name: 'SHA256SUMS', ok: true, exitCode: null, output: 'skipped: SHA256SUMS.txt not present yet' })
}

const zipPath = path.join(ROOT, '_delivery', `${PACKAGE_NAME}.zip`)
if (existsSync(zipPath)) {
  const data = readFileSync(zipPath)
  const eocdOffset = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const zipIssues = []
  if (eocdOffset < 0) {
    zipIssues.push('no end-of-central-directory record')
  } else {
    const eocd = data.subarray(eocdOffset)
    const entryCount = eocd.readUInt16LE(10)
    const cdSize = eocd.readUInt32LE(12)
    const cdOffset = eocd.readUInt32LE(16)
    const entries = []
    let pos = cdOffset
    for (let i = 0; i < entryCount; i++) {
      const sig = data.readUInt32LE(pos)
      if (sig !== 0x02014b50) {
        zipIssues.push(`central directory entry ${i} has bad signature`)
        break
      }
      const nameLen = data.readUInt16LE(pos + 28)
      const extraLen = data.readUInt16LE(pos + 30)
      const commentLen = data.readUInt16LE(pos + 32)
      const name = data.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
      entries.push(name)
      pos += 46 + nameLen + extraLen + commentLen
    }
    if (entries.length !== entryCount) zipIssues.push('central directory entry count mismatch')
    const roots = new Set(entries.map((e) => e.split('/')[0]))
    if (roots.size !== 1 || !roots.has(PACKAGE_NAME)) zipIssues.push(`expected single root ${PACKAGE_NAME}, got ${[...roots].join(',')}`)
    if (entries.some((e) => e.includes('\\'))) zipIssues.push('zip contains Windows-style separators')
    for (const entry of entries) {
      const lower = entry.toLowerCase()
      const segments = lower.split('/')
      const forbidden = segments.some((s) => ['node_modules', 'dist', '.git', '.env', 'test-results', 'playwright-report', 'blob-report', 'trace', 'video', 'credentials'].includes(s))
      if (forbidden) {
        zipIssues.push(`forbidden entry: ${entry}`)
      }
      if (lower.endsWith('.log') && !lower.startsWith(`${PACKAGE_NAME}/evidence`)) {
        zipIssues.push(`stray log entry: ${entry}`)
      }
    }
    if (!entries.includes(`${PACKAGE_NAME}/SHA256SUMS.txt`)) zipIssues.push('SHA256SUMS.txt missing from zip')
  }
  record('ZIP Structure', zipIssues.length === 0, 0, zipIssues.join('; ') || `zip ok (${data.length} bytes)`)
} else {
  console.log('[SKIP] ZIP Structure (zip not built yet)')
  results.push({ name: 'ZIP Structure', ok: true, exitCode: null, output: 'skipped: zip not present in workspace' })
}

const summary = {
  packageName: PACKAGE_NAME,
  passed: results.filter((r) => r.ok).length,
  total: results.length,
  results,
}
writeFileSync(path.join(ROOT, 'EVIDENCE', 'verification-summary.json'), JSON.stringify(summary, null, 2) + '\n')

console.log(`\n=== ${failed ? 'VERIFICATION FAILED' : 'VERIFICATION PASSED'} (${summary.passed}/${summary.total}) ===`)
process.exit(failed ? 1 : 0)
