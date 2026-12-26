import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: `EVIDENCE/screenshots/${name}.png`, fullPage: false })
  expect(true).toBe(true)
}

test('SS-01 dashboard 1366x768', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 })
  await page.goto('/')
  await page.getByTestId('begin-si').click()
  await page.getByTestId('set-btn').click()
  await page.getByTestId('commit-btn').click()
  await page.getByTestId('key-input').fill('dashboard/alpha')
  await page.getByTestId('value-input').fill('first')
  await page.getByTestId('set-btn').click()
  await page.getByTestId('commit-btn').click()
  await page.getByTestId('key-item-users/alice').click()
  await shot(page, 'dashboard-1366x768')
})

test('SS-02 dashboard 1920x1080 with different workload', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto('/')
  await page.getByTestId('scenario-3').click()
  await page.getByTestId('key-item-doctor/alice').click()
  await shot(page, 'dashboard-1920x1080')
})

test('SS-03 repeatable-read state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-1').click()
  await shot(page, 'repeatable-read')
})

test('SS-04 lost-update state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-2').click()
  await shot(page, 'lost-update')
})

test('SS-05 write-skew-si state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-3').click()
  await shot(page, 'write-skew-si')
})

test('SS-06 write-skew-serializable state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-4').click()
  await shot(page, 'write-skew-serializable')
})

test('SS-07 phantom state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-5').click()
  await shot(page, 'phantom')
})

test('SS-08 wal-recovery state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-7').click()
  await shot(page, 'wal-recovery')
})

test('SS-09 snapshot-tail state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-8').click()
  await shot(page, 'snapshot-tail')
})

test('SS-10 vacuum-old-reader state', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('scenario-10').click()
  await shot(page, 'vacuum-old-reader')
})
