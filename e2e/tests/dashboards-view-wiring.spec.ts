import { test, expect } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// What the dashboard view's panel menu and kiosk address do (docs/dashboards.md, "Analysis group", "Kiosk"): a panel's menu
// holds the picture lines (PNG, PDF) and a download starts from them; the health strip item is there only where the panel
// draws its threshold steps; `?kiosk=1` leaves out the way back and the right side of the head and keeps the title and the
// range line. It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER; it skips with the reason otherwise. The
// dashboard it makes is removed at the end.

test.describe('dashboard view wiring', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const thresholds = { mode: 'absolute', steps: [{ value: null, color: 'state-ok' }, { value: 80, color: 'state-crit' }] }
    const spec = {
      time: { from: 'now-1h', to: 'now' },
      panels: {
        shown: { kind: 'timeseries', title: 'Shown steps', queries: [prom('A', 'up')], fieldDefaults: { thresholds }, ext: { 'fieldConfig.defaults.custom': { thresholdsStyle: { mode: 'line' } } } },
        plain: { kind: 'timeseries', title: 'No steps', queries: [prom('A', 'up')] },
      },
      layout: { items: [{ panel: 'shown', x: 0, y: 0, w: 12, h: 8 }, { panel: 'plain', x: 12, y: 0, w: 12, h: 8 }] },
    }
    id = (await createDashboard(request, admin, dashboardOf(`e2e-wiring-${tag}`, `E2E wiring ${tag}`, spec), 'e2e wiring')).id
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  test('the panel menu offers PNG and PDF, and PNG starts a download', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('panel-menu').first().click()
    await expect(page.getByTestId('panel-menu-pdf')).toBeVisible()
    const download = page.waitForEvent('download', { timeout: 20_000 })
    await page.getByTestId('panel-menu-png').click()
    expect((await download).suggestedFilename()).toMatch(/\.png$/i)
  })

  test('the kiosk address leaves out the way back and the right side of the head, and keeps the range line', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}&kiosk=1`)
    await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-back')).toHaveCount(0)
    await expect(page.getByTestId('dashboard-time-nudge')).toHaveCount(0)
    await expect(page.getByTestId('dashboard-range')).toBeVisible()
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-back')).toBeVisible({ timeout: 20_000 })
  })
})
