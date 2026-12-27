import { test, expect } from '@playwright/test'
import type { IsolationComparisonExport } from '../src/scenarios/isolationComparison'

test('compare and export both commit schedules without changing the live engine', async ({ page }) => {
  await page.goto('/')
  const byId = (name: string) => page.getByTestId(name)
  const before = await byId('wal-timeline').innerText()
  await byId('isolation-comparison-toggle').click()
  await byId('isolation-step-conflict').click()
  for (const order of ['t1-first', 't2-first'] as const) {
    await byId('isolation-order-' + order).click()
    const preview = byId('isolation-json-preview')
    if (!await preview.isVisible()) await byId('isolation-preview-btn').click()
    const result: IsolationComparisonExport = JSON.parse(await preview.inputValue())
    expect(result.commitOrder).toBe(order)
    expect(result.divergentFromStep).toBe(10)
    expect(result.modes.snapshot.finalConstraint.preserved).toBe(false)
    expect(result.modes.serializable.finalConstraint.preserved).toBe(true)
    expect(result.modes.serializable.conflicts[0]?.actor).toBe(order === 't1-first' ? 'T2' : 'T1')
  }
  expect(await byId('wal-timeline').innerText()).toBe(before)
})
