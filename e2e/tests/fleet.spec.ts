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
    await expect(row.getByTestId('fleet-nodes')).toHaveText(/^≈?[\d,]+$/, { timeout: 20000 })
    await expect(row.getByTestId('fleet-pods')).toHaveText(/^≈?[\d,]+$/)
  })
})

// Resources: the Pods of several clusters in one table. The dev install has one cluster, so the list and each cluster's
// page are answered here: what is held is the screen's own — the merge, the cell of a cluster that fails, the link.
test.describe('Fleet Resources', () => {
  const pod = (name: string, health: string) => ({
    namespace: 'shop', name, status: health === 'error' ? 'CrashLoopBackOff' : 'Running', phase: 'Running', ready: health === 'error' ? '0/1' : '1/1',
    restart_count: 0, node_name: 'node-1', pod_ip: '10.0.0.1', created_at: '2026-01-01T00:00:00Z', health,
  })

  test('merges the clusters, names the one that failed, and links a pod to its cluster', async ({ page }) => {
    await page.route('**/api/v1/clusters?*', (route) => route.fulfill({ json: { items: ['default', 'two', 'three'].map((id) => ({ id, display_name: id, health_status: 'healthy' })) } }))
    await page.route('**/api/v1/cluster/pods/page?*', (route) => {
      const cluster = new URL(route.request().url()).searchParams.get('cluster')
      if (cluster === 'three') return route.fulfill({ status: 503, json: { detail: 'connection refused' } })
      const items = cluster === 'two' ? [pod('web', 'error')] : [pod('web', 'ok')]
      return route.fulfill({ json: { items, total: items.length, revision: '', source: 'list', passive: true } })
    })

    await page.goto('/fleet?cluster=default&tab=resources')
    const rows = page.getByTestId('fleet-pod-row')
    await expect(rows).toHaveCount(2, { timeout: 20000 })
    await expect(rows.first()).toContainText('two')
    await expect(page.getByTestId('fleet-cell-three')).toContainText('Unreachable')
    await expect(page.getByTestId('fleet-missing')).toBeVisible()
    await expect(rows.first().getByTestId('fleet-pod-link')).toHaveAttribute('href', '/workloads/pods?cluster=two&detail=Pod%2Fshop%2Fweb')
  })

  test('turns the table to Deployments and opens one in its own cluster', async ({ page }) => {
    const deployment = { namespace: 'shop', name: 'web', status: 'Available', desired: 2, ready: 2, updated: 2, available: 2, image: 'nginx:1', created_at: '2026-01-01T00:00:00Z', health: 'ok' }
    await page.route('**/api/v1/clusters?*', (route) => route.fulfill({ json: { items: ['default', 'two'].map((id) => ({ id, display_name: id, health_status: 'healthy' })) } }))
    await page.route('**/api/v1/cluster/pods/page?*', (route) => route.fulfill({ json: { items: [], total: 0, revision: '', source: 'list', passive: true } }))
    await page.route('**/api/v1/cluster/deployments/page?*', (route) => route.fulfill({ json: { items: [deployment], total: 1, passive: true } }))

    await page.goto('/fleet?cluster=default&tab=resources')
    await page.getByTestId('fleet-kind').click()
    await page.getByTestId('fleet-kind-deployments').click()
    const rows = page.getByTestId('fleet-workload-row')
    await expect(rows).toHaveCount(2, { timeout: 20000 })
    const link = rows.filter({ hasText: 'two' }).getByTestId('fleet-workload-link')
    await expect(link).toHaveAttribute('href', '/workloads/deployments?cluster=two&detail=Deployment%2Fshop%2Fweb')
    await link.click()
    await expect(page).toHaveURL(/\/workloads\/deployments\?cluster=two&detail=Deployment/)
    await expect(page.getByRole('dialog')).toBeVisible()
  })
})
