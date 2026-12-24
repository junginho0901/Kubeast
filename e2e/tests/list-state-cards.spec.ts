import { test, expect } from '@playwright/test'

// The summary cards of a list are buttons: a pressed card keeps the rows of its state and puts it in the address, the
// same card again or Total shows all. Reads `self` (kube-system has healthy Deployments); nothing is changed.
// Written, not run in this wave.

const CLUSTER = 'self'

test('Deployments: pressing the Healthy card keeps ?state=healthy and its rows, pressing it again takes it out', async ({ page }) => {
  await page.goto(`/workloads/deployments?cluster=${CLUSTER}&namespace=kube-system`)
  const healthy = page.getByTestId('stat-card-healthy')
  await expect(healthy).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('stat-card-total')).toHaveAttribute('aria-pressed', 'true')
  const shown = Number((await healthy.innerText()).match(/\d+/)?.[0] ?? '-1')
  expect(shown, 'kube-system has a healthy Deployment (coredns)').toBeGreaterThan(0)

  await healthy.click()
  await expect(healthy).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/state=healthy/)
  await expect(page.locator('tbody tr').filter({ hasText: /\S/ })).toHaveCount(shown)
  // the card still says how many rows it holds while it is pressed
  expect(Number((await healthy.innerText()).match(/\d+/)?.[0])).toBe(shown)

  await healthy.click()
  await expect(healthy).toHaveAttribute('aria-pressed', 'false')
  await expect(page).not.toHaveURL(/state=/)
  await expect(page.getByTestId('stat-card-total')).toHaveAttribute('aria-pressed', 'true')
})
