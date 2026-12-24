import fs from 'node:fs'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'

import { kindOf, readsByGet } from './live-frames'

// A list whose read failed says so — "Could not read the list: <the server's reason>" with Retry — instead of an
// empty list ("No items." read as "there are none": no audit rows, no alerts firing). And a list that keeps its
// rows when a later read fails says the read failed and that the rows are from before. Each read is answered in the
// browser with a 503 and a reason of its own; Retry after the stand-in is lifted reads the list again. A cluster list
// that would take its first rows over its socket (features.sharedWatch.firstRows) is told there that none come, so its
// screen makes the read answered here, as with the switch off.

const EN = JSON.parse(fs.readFileSync(path.join(__dirname, '../../frontend/src/i18n/locales/en.json'), 'utf8'))
const REASON = 'e2e stand-in: the store did not answer'
const readFailed = EN.common.readFailed.replace('{{reason}}', REASON)

async function failReads(page: Page, pathname: string, when: (u: URL) => boolean = () => true): Promise<() => Promise<void>> {
  const match = (u: URL) => u.pathname === pathname && when(u)
  const handler = async (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({ status: 503, json: { detail: REASON } })
  }
  await page.route(match, handler)
  return () => page.unroute(match, handler)
}

const LISTS: { screen: string; read: string; when?: (u: URL) => boolean; readsAgain?: true }[] = [
  { screen: '/admin/clusters', read: '/api/v1/clusters', when: (u) => !u.searchParams.has('accessibleOnly') },
  { screen: '/admin/roles', read: '/api/v1/auth/roles' },
  { screen: '/admin/organizations', read: '/api/v1/auth/admin/organizations' },
  { screen: '/admin/audit', read: '/api/v1/auth/admin/audit-logs' },
  { screen: '/admin/session-recordings', read: '/api/v1/cluster/recordings' },
  { screen: '/admin/ai-usage', read: '/api/v1/auth/admin/ai-usage' },
  { screen: '/admin/investigations', read: '/api/v1/ai/investigations' },
  // Alerts reads its list again by itself every 30 s: under load that read can come between lifting the stand-in
  // and Retry and take the row away first, which is the list read again too
  { screen: '/alerts?cluster=self', read: '/api/v1/alerts/inbox', readsAgain: true },
]

test.describe('a list whose read failed says so', () => {
  for (const l of LISTS) {
    test(`${l.screen}: the reason and Retry, not an empty list`, async ({ page }) => {
      const lift = await failReads(page, l.read, l.when)
      await page.goto(l.screen)
      test.skip(new URL(page.url()).pathname !== l.screen.split('?')[0], `${l.screen} is not on this install`)
      const row = page.getByTestId('table-load-error')
      await expect(row).toContainText(readFailed, { timeout: 20_000 })
      await expect(page.getByText(EN.common.listEmpty, { exact: true }), 'no "No items." beside it').toHaveCount(0)
      await lift()
      const retry = row.getByTestId('table-load-error-retry').click({ timeout: l.readsAgain ? 5_000 : undefined })
      await (l.readsAgain ? retry.catch(() => undefined) : retry)
      await expect(page.getByTestId('table-load-error'), 'Retry read the list again').toHaveCount(0, { timeout: 20_000 })
    })
  }

  test('/timeline: the reason and Retry, not "No events"', async ({ page }) => {
    const lift = await failReads(page, '/api/v1/cluster/timeline')
    await page.goto('/timeline?cluster=self')
    await expect(page.getByTestId('timeline-read-error')).toContainText(readFailed, { timeout: 20_000 })
    await lift()
    await page.getByRole('alert').filter({ has: page.getByTestId('timeline-read-error') }).getByRole('button', { name: EN.common.retry }).click()
    await expect(page.getByTestId('timeline-read-error')).toHaveCount(0, { timeout: 20_000 })
  })

  test("Dashboard → Top resources: pods the metrics API could not list say so with the server's reason", async ({ page }) => {
    // the answer k8s-service gives when the pod metrics read failed and the node one worked (pod_metrics_error)
    await page.route((u) => u.pathname === '/api/v1/cluster/metrics/top-resources', (route) => route.fulfill({
      json: { top_pods: [], top_nodes: [{ name: 'e2e-node', cpu: '100m', cpu_percent: '5%', memory: '200Mi', memory_percent: '10%' }], pod_metrics_error: REASON },
    }))
    await page.goto('/?cluster=self')
    const card = page.getByTestId('top-pods-metrics-error')
    await expect(card).toContainText(EN.dashboard.topPods.metricsError, { timeout: 30_000 })
    await expect(card).toContainText(REASON)
  })

  test('/admin/audit: a Refresh that fails keeps the rows and says they are from before', async ({ page }) => {
    await page.goto('/admin/audit')
    // a row of the log (its time), not the Loading row the table shows first
    await expect(page.locator('tbody tr').first()).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, { timeout: 20_000 })
    // the rows by what they say (the line above the table takes a row's height from Fit, so not by count)
    const firstRow = async () => (await page.locator('tbody tr').first().innerText()).trim()
    const before = await firstRow()
    const lift = await failReads(page, '/api/v1/auth/admin/audit-logs')
    await page.getByRole('button', { name: EN.adminAudit.refresh, exact: true }).click()
    const line = page.getByTestId('refresh-failed')
    await expect(line).toHaveText(new RegExp(`^Refresh failed at \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}: ${REASON}$`), { timeout: 20_000 })
    expect(await firstRow(), 'the rows stay').toBe(before)
    await lift()
    await page.getByRole('button', { name: EN.adminAudit.refresh, exact: true }).click()
    await expect(line, 'a read that works takes the line away').toHaveCount(0, { timeout: 20_000 })
  })

  test("a cluster list the server failed says its code and the server's reason, not an empty list", async ({ page }) => {
    await readsByGet(page, (p) => kindOf(p) === 'configmaps')
    const lift = await failReads(page, '/api/v1/cluster/namespaces/default/configmaps')
    await page.goto('/configuration/configmaps?cluster=self&namespace=default')
    await expect(page.getByTestId('table-load-error')).toContainText(`Could not load ConfigMap (server error 503): ${REASON}`, { timeout: 20_000 })
    await lift()
  })

  test("Users and the dashboard's top resources say the server's reason when their read failed", async ({ page }) => {
    const liftUsers = await failReads(page, '/api/v1/auth/admin/users')
    await page.goto('/admin/users')
    await expect(page.getByTestId('users-read-failed')).toHaveText(readFailed, { timeout: 20_000 })
    await liftUsers()
    const liftTop = await failReads(page, '/api/v1/cluster/metrics/top-resources')
    await page.goto('/?cluster=self')
    await expect(page.getByTestId('top-resources-read-failed').first()).toHaveText(readFailed, { timeout: 30_000 })
    await liftTop()
  })

  test("VolumeAttachments and the Resource Graph say the server's reason when their read failed", async ({ page }) => {
    await readsByGet(page, (p) => kindOf(p) === 'volumeattachments')
    const liftVa = await failReads(page, '/api/v1/cluster/volumeattachments')
    await page.goto('/storage?tab=volumeattachments&cluster=self')
    await expect(page.getByTestId('volumeattachments-read-failed')).toHaveText(readFailed, { timeout: 20_000 })
    await liftVa()
    const liftGraph = await failReads(page, '/api/v1/resource-graph')
    await page.goto('/cluster/resource-graph?cluster=self&namespace=default')
    await expect(page.getByTestId('resource-graph-error')).toContainText(`Could not load Resource Graph (server error 503): ${REASON}`, { timeout: 30_000 })
    await liftGraph()
  })

  test("a drawer's YAML tab whose read failed says the server's reason", async ({ page }) => {
    const lift = await failReads(page, '/api/v1/cluster/resources/yaml')
    await page.goto(`/configuration/configmaps?cluster=self&namespace=default&detail=${encodeURIComponent('ConfigMap/default/kube-root-ca.crt')}`)
    const drawer = page.locator('[data-testid="resource-drawer"]').last()
    await drawer.getByRole('button', { name: 'YAML', exact: true }).click({ timeout: 30_000 })
    await expect(drawer.getByTestId('yaml-read-error')).toHaveText(`${EN.common.yamlError} ${REASON}`, { timeout: 30_000 })
    await lift()
  })
})
