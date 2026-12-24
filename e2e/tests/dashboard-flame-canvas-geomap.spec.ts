import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// The flame graph, canvas and geomap panels on one dashboard (6-11, 6-12, 6-13). The series come from PromQL that only
// writes labels (label_replace over vector()), so the cluster's Prometheus needs no seed. Each panel draws from the answer
// the dashboard already reads; the geomap draws its land outline from the console itself, so no request leaves for a map
// tile. The dashboard is made through the API for the cluster E2E_CLICKPATH_CLUSTER and deleted after. It skips with the
// reason when the dashboards module is off for the cluster.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_CLICKPATH_CLUSTER || 'default'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

test.describe('dashboard panels: flame graph, canvas and geomap', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const name = `e2e-flame-canvas-geomap-${Date.now().toString(36)}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards')) {
      skip = `the dashboards module must be on for ${CLUSTER}`
      return
    }
    const prom = (expr: string) => [{ refId: 'A', store: 'prometheus', expr, instant: true }]
    const label = (expr: string, key: string, value: string) => `label_replace(${expr}, "${key}", "${value}", "", "")`
    const element = (type: string, text: Record<string, string>, left: number) => ({
      type, name: type, config: { text }, background: { color: { fixed: '#38bdf8' } }, placement: { left, top: 10, width: 120, height: 50 },
    })
    const dashboard = {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name, title: `E2E flame canvas geomap ${name}`, scope: { cluster: CLUSTER } },
      spec: {
        time: { from: 'now-1h', to: 'now' },
        panels: {
          flame: { kind: 'flamegraph', title: 'Flame', queries: prom(label('vector(3)', 'stack', 'main;handler;query')) },
          canvas: { kind: 'canvas', title: 'Canvas', options: { root: { type: 'frame', elements: [element('rectangle', { mode: 'fixed', fixed: 'Hello' }, 0), element('ellipse', { mode: 'fixed', fixed: 'Round' }, 140)] } } },
          geo: { kind: 'geomap', title: 'Map', queries: prom(label(label('vector(5)', 'lat', '37.5'), 'lon', '127')) },
        },
        layout: { items: [{ panel: 'flame', x: 0, y: 0, w: 12, h: 8 }, { panel: 'canvas', x: 12, y: 0, w: 12, h: 8 }, { panel: 'geo', x: 0, y: 8, w: 12, h: 8 }] },
      },
    }
    const created = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, visibility: 'private', message: 'e2e flame canvas geomap' } })
    expect(created.ok(), await created.text()).toBeTruthy()
    id = (await created.json()).dashboard.metadata.id
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  test('each draws its body, and the map asks nothing of any outside address', async ({ page }) => {
    const outside: string[] = []
    const own = new URL(String(test.info().project.use.baseURL ?? 'http://localhost')).origin
    page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(own)) outside.push(r.url()) })
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('flame-panel')).toBeVisible()
    await expect(page.getByTestId('flame-rect').first()).toBeVisible()
    await expect(page.getByTestId('canvas-panel')).toBeVisible()
    await expect(page.getByTestId('canvas-element')).toHaveCount(2)
    await expect(page.getByTestId('geomap-panel')).toBeVisible()
    await expect(page.getByTestId('geomap-marker')).toHaveCount(1)
    await expect(page.getByTestId('geomap-land')).toBeVisible()
    expect(outside).toEqual([])
  })

  test('a click on a flame frame opens its menu, the menu shows that frame alone, and the button goes back', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await page.getByTestId('flame-rect').nth(1).click()
    await page.getByTestId('flame-menu-focus').click()
    await expect(page.getByTestId('flame-reset')).toBeVisible()
    await page.getByTestId('flame-reset').click()
    await expect(page.getByTestId('flame-reset')).toHaveCount(0)
  })
})
