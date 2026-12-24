import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The legend of the trend and XY chart panels clicks as a time series legend does: a click on a name keeps that series and
// a second click brings all back, the colour mark hides one, and a hidden series is not drawn while its entry stays. It
// runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER and skips with the reason otherwise. The dashboard it
// makes is removed at the end.

const q = (refId: string, expr: string, legend: string) => ({ ...prom(refId, expr, false), legend })
// the first query is the x axis, so four queries draw three series
const queries = [q('A', 'vector(1)', 'x'), q('B', 'vector(2)', 'alpha'), q('C', 'vector(3)', 'beta'), q('D', 'vector(4)', 'gamma')]

test.describe('dashboards xy legend', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const m = await createDashboard(request, admin, dashboardOf(`e2e-xy-legend-${tag}`, `E2E xy legend ${tag}`, {
      time: { from: 'now-1h', to: 'now' },
      panels: {
        trend: { kind: 'trend', title: 'Trend', queries },
        xy: { kind: 'xychart', title: 'XY', queries },
      },
      layout: { items: [{ panel: 'trend', x: 0, y: 0, w: 12, h: 9 }, { panel: 'xy', x: 12, y: 0, w: 12, h: 9 }] },
    }), 'e2e xy legend')
    id = m.id
  })

  test.afterAll(async ({ request }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  for (const [panel, drawn] of [['trend-panel', 'trend-line'], ['xychart-panel', 'xychart-series']] as const) {
    test(`${panel}: name click keeps one series, a second brings all back, the colour mark hides one`, async ({ page }: { page: Page }) => {
      await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
      const box = page.getByTestId(panel)
      await expect(box).toBeVisible({ timeout: 20_000 })
      const frame = page.locator('[data-testid="dashboard-panel"]').filter({ has: box })
      const names = frame.getByTestId('xy-legend-name')
      const lines = frame.getByTestId(drawn)
      await expect(names).toHaveCount(3)
      await expect(lines).toHaveCount(3)

      await names.nth(1).click()
      await expect(lines).toHaveCount(1)
      await expect(names.nth(0)).toHaveAttribute('aria-pressed', 'false')
      await expect(names.nth(1)).toHaveAttribute('aria-pressed', 'true')
      await names.nth(1).click()
      await expect(lines).toHaveCount(3)

      await frame.getByTestId('xy-legend-dot').nth(2).click()
      await expect(lines).toHaveCount(2)
      await expect(names.nth(2)).toHaveAttribute('aria-pressed', 'false')
      await expect(names).toHaveCount(3)
    })
  }
})
