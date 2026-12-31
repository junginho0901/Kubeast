import { test, expect } from '@playwright/test'
import { bearer, login } from './dashboards-ui-support'
import { skipUnlessKit } from './kit-flag'

// Admin > Data sources (chart alerting.mode b): the alerting targets of a cluster are read, a refused value is said
// beside its field, and a save shows in the table. Skipped on an install in another mode.

test.describe('the alerting targets of a cluster', () => {
  let admin = ''
  let skip = ''
  let cluster = ''
  let before: Record<string, unknown> = {}

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    const features = await (await request.get('/api/v1/cluster/features', { headers: bearer(admin) })).json()
    if (features?.alerting?.mode !== 'b') { skip = 'alerting.mode is not b'; return }
    const list = await (await request.get('/api/v1/clusters?accessibleOnly=true', { headers: bearer(admin) })).json()
    cluster = list.items[0].id
    before = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
  })

  test.beforeEach(() => {
    skipUnlessKit('E2E_ALERTING_B', skip)
  })

  test.afterAll(async ({ request }) => {
    if (!cluster) return
    const now = await (await request.get(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin) })).json()
    if (now.version === before.version) return
    await request.put(`/api/v1/clusters/${cluster}/alerting`, { headers: bearer(admin), data: { ...before, version: now.version } })
  })

  test('is edited from the Data sources line, and a refused value is said at its field', async ({ page }) => {
    // the admin group of the sidebar is open on an admin page
    await page.goto('/admin/audit')
    await page.getByTestId('nav-data-sources').click()
    await expect(page).toHaveURL(/\/admin\/data-sources/)
    await page.getByTestId('data-sources-tab-alerting').click()
    await page.getByTestId(`data-sources-alerting-${cluster}`).click()
    const namespace = page.getByTestId('alerting-rule_namespace')
    await namespace.fill('Not_A_Namespace')
    await page.getByTestId('alerting-save').click()
    await expect(namespace).toHaveAttribute('aria-invalid', 'true')
    await namespace.fill('e2e-alert-rules')
    await page.getByTestId('alerting-save').click()
    await expect(page.getByTestId('cluster-alerting')).toHaveCount(0)
    await expect(page.getByTestId('data-sources-table-alerting')).toContainText('e2e-alert-rules')
  })

  test('opens a cluster\'s Stores window without changing the chosen cluster', async ({ page, request }) => {
    const features = await (await request.get('/api/v1/cluster/features', { headers: bearer(admin) })).json()
    test.skip(!features?.modules?.enabled?.includes('dashboards'), 'the dashboards module is off')
    await page.goto('/admin/data-sources')
    await expect(page.getByTestId(`data-sources-stores-${cluster}`)).toBeVisible()
    // the chosen cluster as the app keeps it: the address need not name one
    const stored = () => page.evaluate(() => localStorage.getItem('kubeast:current-cluster'))
    const chosen = await stored()
    await page.getByTestId(`data-sources-stores-${cluster}`).click()
    await expect(page.getByTestId('cluster-stores')).toBeVisible()
    expect(await stored()).toBe(chosen)
  })
})
