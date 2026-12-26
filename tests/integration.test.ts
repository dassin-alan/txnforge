import { describe, it, expect } from 'vitest'
import { runScenario } from '../src/core/index.ts'
import { makeEngine, begin, set, commitOk } from './helpers.ts'
import { commitTransaction, crashEngine, restoreEngine, vacuumVersions, beginTransaction } from '../src/core/index.ts'

describe('Integration scenarios', () => {
  it('INT-82 repeatable read scenario passes', () => {
    const outcome = runScenario(1)
    expect(outcome.pass).toBe(true)
  })

  it('INT-83 lost update scenario passes', () => {
    const outcome = runScenario(2)
    expect(outcome.pass).toBe(true)
  })

  it('INT-84 write skew allowed under SI', () => {
    const outcome = runScenario(3)
    expect(outcome.pass).toBe(true)
  })

  it('INT-85 write skew prevented under serializable', () => {
    const outcome = runScenario(4)
    expect(outcome.pass).toBe(true)
  })

  it('INT-86 phantom scenario passes', () => {
    const outcome = runScenario(5)
    expect(outcome.pass).toBe(true)
  })

  it('INT-87 crash before commit scenario passes', () => {
    const outcome = runScenario(7)
    expect(outcome.pass).toBe(true)
  })

  it('INT-88 snapshot tail recovery scenario passes', () => {
    const outcome = runScenario(8)
    expect(outcome.pass).toBe(true)
  })

  it('INT-89 vacuum old reader scenario passes', () => {
    const outcome = runScenario(10)
    expect(outcome.pass).toBe(true)
  })

  it('INT-90 commit idempotency after recovery scenario passes', () => {
    const outcome = runScenario(11)
    expect(outcome.pass).toBe(true)
  })

  it('INT-extra full pipeline: commit, crash, restore, vacuum, replay all consistent', () => {
    const engine = makeEngine()
    const tx = begin(engine)
    set(engine, tx, 'x', '1', 'ip-s1')
    commitOk(engine, tx, 'ip-c1')
    const crash = crashEngine(engine, 'ip-crash')
    if (!crash.ok) throw new Error('crash failed')
    const restore = restoreEngine(crash.data.durableState, 'ip-restore')
    const restored = restore.engine
    expect(restored.versionStore['x']).toHaveLength(1)
    const tx2 = begin(restored)
    set(restored, tx2, 'x', '2', 'ip-s2')
    commitOk(restored, tx2, 'ip-c2')
    vacuumVersions(restored, 'ip-vac')
    expect(restored.versionStore['x'].length).toBeLessThanOrEqual(2)
    expect(restored.versionStore['x'][restored.versionStore['x'].length - 1].value).toBe('2')
    const reader = begin(restored)
    const before = restored.walSequence
    const b = beginTransaction(restored, 'snapshot', 'ip-dup')
    const dup = beginTransaction(restored, 'snapshot', 'ip-dup')
    expect(dup).toEqual(b)
    expect(restored.walSequence).toBe(before + 1)
    expect(commitTransaction(restored, reader, 'ip-readonly-commit').ok).toBe(true)
  })
})
