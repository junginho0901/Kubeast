import { test, expect } from '@playwright/test'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, bearer, login, moduleOff } from './dashboards-crud-support'

// The import by a dashboard's number on grafana.com, which a chart switch turns on (modules.dashboards.grafanaCom.enabled,
// off by default). It never presses the import and never sends a number: the test cluster reads nothing outside it. It
// checks that the switch decides what exists: off, the import page has no input for a number, the status route is 404
// and a body with gnet_id is refused as an unknown field; on, the input and the status route are there.
//
// It runs when the dashboards module is on for the cluster and skips with the reason otherwise.

test.describe('dashboards: import by a grafana.com number', () => {
  let admin = ''
  let skip = ''

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('the status route and the import page agree with the switch', async ({ request, page }) => {
    const status = await request.get('/api/v1/dashboards/import/grafana-com', { headers: bearer(admin) })
    expect([200, 404]).toContain(status.status())
    await page.goto('/dashboards/import', ACT)
    await expect(page.getByTestId('dashboard-import')).toBeVisible({ timeout: 20_000 })
    if (status.status() === 200) {
      expect((await status.json()).host).toBe('grafana.com')
      await expect(page.getByTestId('import-grafana-com')).toBeVisible({ timeout: 20_000 })
      await page.getByTestId('import-gnet-id').fill('https://grafana.com/grafana/dashboards/1860', ACT)
      await expect(page.getByTestId('import-gnet-invalid')).toBeVisible()
      await expect(page.getByTestId('import-gnet-run')).toBeDisabled()
    } else {
      await expect(page.getByTestId('import-grafana-com')).toHaveCount(0)
      await expect(page.getByTestId('import-gnet-id')).toHaveCount(0)
    }
  })

  test('with the switch off a number is an unknown field, and the check never reads outside', async ({ request }) => {
    const status = await request.get('/api/v1/dashboards/import/grafana-com', { headers: bearer(admin) })
    test.skip(status.status() === 200, 'the switch is on: a number would be read from grafana.com, which this test does not do')
    const post = await request.post('/api/v1/dashboards/import/grafana-com', { headers: bearer(admin), data: { gnet_id: 1860 } })
    expect([404, 405]).toContain(post.status())
    const named = await request.post('/api/v1/dashboards/import', { headers: bearer(admin), data: { gnet_id: 1860 } })
    expect(named.status()).toBe(400)
    expect(await named.text()).toContain('unknown field')
    const preview = await request.post('/api/v1/dashboards/import/preview', { headers: bearer(admin), data: { gnet_id: 1860 } })
    expect(await preview.text()).toContain('unknown field')
  })
})
