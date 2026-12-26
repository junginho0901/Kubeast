import { test, expect } from '@playwright/test'

// Fleet: one line per cluster, through the gateway. With the one cluster of the dev install the menu line is hidden;
// the screen itself still draws that cluster's counts, read by /cluster/cluster-counts.

test.describe('Fleet', () => {
  test('counts a cluster through the gateway and draws its line', async ({ page }) => {
    const headers = { 'X-Requested-With': 'XMLHttpRequest' }
    const counts = await page.request.get('/api/v1/cluster/cluster-counts?cluster=default', { headers })
    expect(counts.status()).toBe(200)
    const body = await counts.json()
    expect(body.node_count).toBeGreaterThan(0)
    expect(body.pod_count).toBeGreaterThan(0)

    await page.goto('/fleet?cluster=default')
    const row = page.getByTestId('fleet-row-default')
    await expect(row.getByTestId('fleet-nodes')).toHaveText(/^≈?\d+$/, { timeout: 20000 })
    await expect(row.getByTestId('fleet-pods')).toHaveText(/^≈?\d+$/)
  })
})
