import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// A table panel of a long page draws only the rows in view (frontend/src/modules/dashboards/panels/TableRows.tsx): the rows
// drawn stay few while the page is scrolled and keyed, End reaches the last row, a row focused by a key is not under the
// header or the footer, and an opened nested row keeps the row after it in place. What jsdom cannot give: real row heights
// (ResizeObserver on a tbody), the sticky header and footer, and the focus scroll.
//
// The rows come from the range query the page sends (/api/v1/obs/prometheus/query_range), answered here by a stand-in with
// one series of ROWS points that the panel's seriesToRows transform turns into ROWS table rows (a series table is cut at
// 200 series, a table of transformed rows is not), so the test needs no seed; it needs the dashboards module on for the
// cluster (E2E_CLICKPATH_CLUSTER, default `default`). A page that does not come out long fails the test.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_CLICKPATH_CLUSTER || 'default'
const ROWS = 600
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

test.describe('table panel: a long page is windowed', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const name = `e2e-table-window-${Date.now().toString(36)}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards')) {
      skip = `the dashboards module must be on for ${CLUSTER}`
      return
    }
    const dashboard = {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name, title: `E2E ${name}`, scope: { cluster: CLUSTER } },
      spec: {
        time: { from: 'now-6h', to: 'now' },
        panels: { t: { kind: 'table', title: 'Long', options: { footer: { show: true } }, transforms: [{ id: 'seriesToRows' }], queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } },
        layout: { items: [{ panel: 't', x: 0, y: 0, w: 24, h: 12 }] },
      },
    }
    const res = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, visibility: 'private', message: 'e2e table window' } })
    expect(res.ok(), await res.text()).toBeTruthy()
    id = (await res.json()).dashboard.metadata.id as string
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(async ({ page }) => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
    const now = Math.floor(Date.now() / 1000)
    // the panel reads the module's answer shape (PrometheusRangeResponse: available + results with {t, v} points), not Prometheus's own
    const points = Array.from({ length: ROWS }, (_, i) => ({ t: now - (ROWS - i) * 15, v: i + 1 }))
    await page.route(/\/api\/v1\/obs\/prometheus\/query_range(\?|$)/, (route) => route.fulfill({ json: { available: true, results: [{ metric: { pod: 'pod-a' }, points }] } }))
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('table-panel-row').first()).toBeVisible({ timeout: 30_000 })
    // the page is long: its rows, the header and the footer are the row count
    await expect(page.getByTestId('table-panel').locator('table')).toHaveAttribute('aria-rowcount', String(ROWS + 2))
  })

  test('draws a few rows, reaches the last with End and keeps the focused row out from under the header', async ({ page }) => {
    const rows = page.getByTestId('table-panel-row')
    expect(await rows.count()).toBeLessThan(80)
    await rows.first().focus()
    for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowDown')
    const focused = page.locator('tr[data-testid="table-panel-row"]:focus')
    await expect(focused).toHaveAttribute('data-row-index', '25')
    const head = await page.getByTestId('table-panel').locator('thead').boundingBox()
    const at = await focused.boundingBox()
    expect(at && head && at.y >= head.y + head.height - 1).toBe(true)
    await page.keyboard.press('PageDown')
    // the focus moves once the list has scrolled and drawn the row
    await expect.poll(async () => Number(await focused.getAttribute('data-row-index'))).toBeGreaterThan(25 + 3)
    // and the row stops above the sticky footer
    await expect.poll(async () => {
      const [row, bar] = [await focused.boundingBox(), await page.getByTestId('table-panel-footer').boundingBox()]
      return !!row && !!bar && row.y + row.height <= bar.y + 1
    }).toBe(true)
    await page.keyboard.press('End')
    await expect(page.locator('tr[data-testid="table-panel-row"]:focus')).toHaveAttribute('data-row-index', String(ROWS - 1))
    expect(await rows.count()).toBeLessThan(80)
    // the last row is not under the sticky footer
    const foot = await page.getByTestId('table-panel-footer').boundingBox()
    const last = await page.locator('tr[data-testid="table-panel-row"]:focus').boundingBox()
    expect(last && foot && last.y + last.height <= foot.y + 1).toBe(true)
    await page.keyboard.press('Home')
    await expect(page.locator('tr[data-testid="table-panel-row"]:focus')).toHaveAttribute('data-row-index', '0')
  })

  test('a scroll keeps the rows drawn few, and rows below one another do not overlap', async ({ page }) => {
    const scroller = page.getByTestId('table-panel').locator('[data-list-bounded]')
    await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight / 2 })
    await expect.poll(async () => page.getByTestId('table-panel-row').count()).toBeLessThan(80)
    const boxes = await page.getByTestId('table-panel-row').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.bottom] }))
    for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThanOrEqual(boxes[i - 1][1] - 1)
  })
})
