import { test, expect, type Page } from '@playwright/test'

// A metrics store whose registration may mix clusters: the server says so beside the numbers, and the screens show its
// words. The kit has one cluster per store, so the warning is laid over the answers the cluster gave: this holds where
// the screens show it and that they show none without it.

const WARNING = 'e2e: this store may hold other clusters\' series'

async function warnClaims(page: Page, on: { value: boolean }) {
  await page.route((u) => u.pathname === '/api/v1/cluster/pvcs', async (route) => {
    const res = await route.fetch()
    // an answer that failed is passed on as it is: an empty list here would read as a cluster with no claim
    if (!res.ok()) return route.fulfill({ response: res })
    const list = await res.json()
    const items = Array.isArray(list) ? list : []
    await route.fulfill({ response: res, json: on.value ? items.map((c) => ({ ...c, usage_store_warning: WARNING })) : items })
  })
}

const openStorage = async (page: Page) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Storage analysis/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

test.describe('a store that may mix clusters', () => {
  test('the storage analysis window says it over the claims', async ({ page }) => {
    const on = { value: true }
    await warnClaims(page, on)
    const claims = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/cluster/pvcs')
    await openStorage(page)
    const listed = await claims
    expect(listed.status()).toBe(200)
    test.skip(((await listed.json()) as unknown[]).length === 0, 'the cluster has no claim to show')
    await expect(page.getByTestId('store-warnings')).toHaveText(WARNING)

    on.value = false
    await openStorage(page)
    await expect(page.getByRole('dialog').getByText(/^Showing 1-/)).toBeVisible()
    await expect(page.getByTestId('store-warnings')).toHaveCount(0)
  })

  test('the GPU pods table says it', async ({ page }) => {
    await page.route((u) => u.pathname === '/api/v1/cluster/gpu/metrics', (route) =>
      route.fulfill({ json: { available: true, gpus: [], warnings: [WARNING] } }))
    await page.goto('/gpu/pods')
    await expect(page.getByTestId('store-warnings')).toHaveText(WARNING)
  })
})
