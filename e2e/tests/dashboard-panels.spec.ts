import { readFileSync } from 'node:fs'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// The dashboards module's eight panel kinds drawn on one dashboard over the seed's data (the clickpath kit's seed.py):
// a time series, a stat, a gauge, a bar gauge, a table, a logs panel, a text panel and a traces panel; then the traces
// panel's notes, span pane, missing trace and search table, and the TraceQL and LogQL metric panels, each on a dashboard
// of their own. The dashboard is made through the API (POST /api/v1/dashboards/) for the cluster E2E_CLICKPATH_CLUSTER
// and deleted after.
//
// It runs when E2E_CLICKPATH_IDS names the seed's ids.json (seed.py plan) and the dashboards module is on for the
// cluster, with the cluster's Prometheus scraping the seed (job ds-seed), its log store and trace store holding the
// seed's lines and traces. It skips with the reason otherwise; the search table and metric panels tests also skip when
// features.traceStore is off for the cluster (a Tempo that serves no TraceQL metrics still fails it).

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_CLICKPATH_CLUSTER || 'default'
const IDS_FILE = process.env.E2E_CLICKPATH_IDS || ''
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

interface Ids { namespaces: string[]; fixed: Record<string, string> }

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

test.describe('dashboard panels: the eight kinds over the seed', () => {
  let admin = ''
  let skip = ''
  let traceStore = false
  let id = ''
  let ids: Ids = { namespaces: [], fixed: {} }
  const name = `e2e-panels-${Date.now().toString(36)}`

  test.beforeAll(async ({ request }) => {
    if (!IDS_FILE) {
      skip = 'runs over the seed: set E2E_CLICKPATH_IDS to the seed ids.json (seed.py plan)'
      return
    }
    ids = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids
    admin = await login(request)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards')) {
      skip = `the dashboards module must be on for ${CLUSTER}`
      return
    }
    traceStore = features.traceStore?.enabled === true && (features.traceStore.clusters ?? []).includes(CLUSTER)
    // the time series panel reads rate(...[2m]), which answers only once the series has two samples inside one window
    // (the seed counter moves each 15 s round and Prometheus scrapes each 15 s): wait until the store answers that query
    test.setTimeout(240_000)
    await expect.poll(async () => {
      const res = await request.get('/api/v1/cluster/prometheus/query', {
        headers: bearer(admin),
        params: { cluster: CLUSTER, query: 'sum by (service) (rate(ds_seed_requests_total[2m]))' },
        failOnStatusCode: false,
      })
      if (!res.ok()) return -1
      const body = await res.json()
      return body.available === true ? (body.results ?? []).length : -1
    }, { message: 'the seed counter has a rate the time series panel can draw', intervals: [5_000], timeout: 200_000 }).toBeGreaterThan(0)
    const ns = ids.namespaces[0]
    const trace = ids.fixed[ns]
    const prom = (refId: string, expr: string, instant = false) => ({ refId, store: 'prometheus', expr, instant })
    const dashboard = {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name, title: `E2E panels ${name}`, scope: { cluster: CLUSTER } },
      spec: {
        time: { from: 'now-1h', to: 'now' },
        panels: {
          ts: { kind: 'timeseries', title: 'Requests', queries: [prom('A', 'sum by (service) (rate(ds_seed_requests_total[2m]))')] },
          stat: { kind: 'stat', title: 'Total', queries: [prom('A', 'sum(ds_seed_requests_total)', true)] },
          gauge: { kind: 'gauge', title: 'Highest', queries: [prom('A', 'max(ds_seed_requests_total)', true)] },
          bar: { kind: 'bargauge', title: 'By service', queries: [prom('A', 'sum by (service) (ds_seed_requests_total)', true)] },
          table: { kind: 'table', title: 'By namespace', queries: [prom('A', 'sum by (namespace, service) (ds_seed_requests_total)', true)] },
          logs: { kind: 'logs', title: 'Lines', queries: [{ refId: 'A', store: 'loki', expr: '{service_name=~"ds-seed.*"}' }] },
          text: { kind: 'text', title: 'Note', options: { mode: 'markdown', content: 'Seeded by the clickpath kit' } },
          trace: { kind: 'traces', title: 'One trace', queries: [{ refId: 'A', store: 'tempo', expr: `{ trace:id = "${trace}" }` }] },
        },
        layout: {
          items: [
            { panel: 'ts', x: 0, y: 0, w: 12, h: 8 }, { panel: 'stat', x: 12, y: 0, w: 4, h: 4 }, { panel: 'gauge', x: 16, y: 0, w: 4, h: 4 },
            { panel: 'bar', x: 20, y: 0, w: 4, h: 8 }, { panel: 'table', x: 12, y: 4, w: 8, h: 4 }, { panel: 'logs', x: 0, y: 8, w: 12, h: 8 },
            { panel: 'text', x: 12, y: 8, w: 12, h: 3 }, { panel: 'trace', x: 12, y: 11, w: 12, h: 8 },
          ],
        },
      },
    }
    const created = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, visibility: 'private', message: 'e2e panels' } })
    expect(created.ok(), await created.text()).toBeTruthy()
    id = (await created.json()).dashboard.metadata.id
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await request.delete(`/api/v1/dashboards/${id}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  test('each of the eight kinds draws its body, and none says it has no data or failed', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-view')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-panel')).toHaveCount(8)
    for (const body of ['timeseries-panel', 'stat-panel', 'gauge-panel', 'bargauge-panel', 'table-panel', 'logs-panel', 'text-panel', 'trace-waterfall']) {
      await expect(page.getByTestId(body), body).toHaveCount(1, { timeout: 30_000 })
    }
    await expect(page.getByTestId('panel-error')).toHaveCount(0)
    await expect(page.getByTestId('panel-no-data')).toHaveCount(0)
    await expect(page.getByTestId('logs-panel-line').first()).toBeVisible()
    await expect(page.getByTestId('trace-span-row').first()).toBeVisible()
    await expect(page.getByTestId('table-panel-row').first()).toBeVisible()
  })

  const extra: string[] = []
  const tempo = (expr: string, refId = 'A') => ({ refId, store: 'tempo', expr })
  const loki = (expr: string, instant = false) => ({ refId: 'A', store: 'loki', expr, instant })

  async function made(request: APIRequestContext, panels: Record<string, unknown>, tag: string): Promise<string> {
    const items = Object.keys(panels).map((panel, i) => ({ panel, x: 0, y: i * 8, w: 24, h: 8 }))
    const dashboard = {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name: `${name}-${tag}`, title: `E2E ${tag} ${name}`, scope: { cluster: CLUSTER } },
      spec: { time: { from: 'now-6h', to: 'now' }, panels, layout: { items } },
    }
    const res = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, visibility: 'private', message: `e2e ${tag}` } })
    expect(res.ok(), await res.text()).toBeTruthy()
    const newId = (await res.json()).dashboard.metadata.id as string
    extra.push(newId)
    return newId
  }

  test.afterAll(async ({ request }) => {
    for (const one of extra) await request.delete(`/api/v1/dashboards/${one}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test('a traces panel reads only the trace it names: another query is not sent and the panel says why', async ({ page, request }) => {
    const ns = ids.namespaces[0]
    const searches: string[] = []
    page.on('request', (r) => { if (new URL(r.url()).pathname.endsWith('/traces/search')) searches.push(r.url()) })
    const dash = await made(request, { trace: { kind: 'traces', title: 'One trace', queries: [tempo(`{ trace:id = "${ids.fixed[ns]}" }`), tempo('{ status = error }', 'B')] } }, 'one')
    await page.goto(`/dashboards/${dash}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', ids.fixed[ns], { timeout: 30_000 })
    await expect(page.getByTestId('panel-notes')).toContainText('Query B: a traces panel shows one trace')
    expect(searches).toHaveLength(0)
  })

  test("a span clicked in a traces panel opens its pane, and clicked again closes it", async ({ page, request }) => {
    const ns = ids.namespaces[0]
    const dash = await made(request, { trace: { kind: 'traces', title: 'One trace', queries: [tempo(`{ trace:id = "${ids.fixed[ns]}" }`)] } }, 'span')
    await page.goto(`/dashboards/${dash}?cluster=${CLUSTER}`)
    const row = page.getByTestId('trace-span-row').first()
    await expect(row).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('trace-span-pane')).toHaveCount(0)
    await row.getByRole('button').first().click()
    await expect(page.getByTestId('trace-span-pane')).toBeVisible()
    await row.getByRole('button').first().click()
    await expect(page.getByTestId('trace-span-pane')).toHaveCount(0)
    // the pane's own Close button closes it too
    await row.getByRole('button').first().click()
    await expect(page.getByTestId('trace-span-pane')).toBeVisible()
    // the button is named for the span it closes, and is found by that name
    await expect(page.getByRole('button', { name: /^Close span / })).toHaveCount(1)
    await page.getByTestId('trace-span-close').click()
    await expect(page.getByTestId('trace-span-pane')).toHaveCount(0)
    // focus goes back to the button that opened the pane (frontend spanFocus.ts)
    await expect(row.getByRole('button').first()).toBeFocused()
  })

  test('a traces panel of a trace the store does not hold says the trace is not in the store, quietly', async ({ page, request }) => {
    const dash = await made(request, { trace: { kind: 'traces', title: 'Missing trace', queries: [tempo(`{ trace:id = "${'0'.repeat(31)}1" }`)] } }, 'missing')
    // the quiet line is for a trace the store answered 404 for; any other answer would draw it too, so the answer is held to 404
    const answered = page.waitForResponse((r) => /\/traces\/trace(\/|\?|$)/.test(new URL(r.url()).pathname + new URL(r.url()).search), { timeout: 30_000 })
    await page.goto(`/dashboards/${dash}?cluster=${CLUSTER}`)
    expect((await answered).status()).toBe(404)
    await expect(page.getByTestId('panel-trace-not-found')).toContainText('This trace is not in', { timeout: 30_000 })
    await expect(page.getByTestId('panel-error')).toHaveCount(0)
    await expect(page.getByTestId('trace-waterfall')).toHaveCount(0)
  })

  test("a table panel of a TraceQL search lists traces, and a row's link opens its trace", async ({ page, request }) => {
    test.skip(!traceStore, `the trace store must be on for ${CLUSTER} (features.traceStore)`)
    const dash = await made(request, { found: { kind: 'table', title: 'Found', queries: [tempo('{ resource.service.name = "ds-seed-front" }')] } }, 'search')
    await page.goto(`/dashboards/${dash}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('trace-search-row').first()).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('trace-search-link').first().click()
    await expect(page).toHaveURL(/[?&]trace=[0-9a-f]+/, { timeout: 20_000 })
    const opened = new URL(page.url()).searchParams.get('trace') as string
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', opened, { timeout: 30_000 })
  })

  test('TraceQL and LogQL metrics draw in a time series and a stat panel, and a logs panel says a metric is not for it', async ({ page, request }) => {
    test.skip(!traceStore, `the trace store must be on for ${CLUSTER} (features.traceStore)`)
    const dash = await made(request, {
      rate: { kind: 'timeseries', title: 'Span rate', queries: [tempo('{ resource.service.name = "ds-seed-front" } | rate()')] },
      count: { kind: 'stat', title: 'Lines', queries: [loki('sum(count_over_time({service_name=~"ds-seed.*"}[5m]))', true)] },
      lines: { kind: 'logs', title: 'Lines as logs', queries: [loki('sum(count_over_time({service_name=~"ds-seed.*"}[5m]))')] },
    }, 'metrics')
    await page.goto(`/dashboards/${dash}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('timeseries-panel')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('stat-panel')).toBeVisible({ timeout: 30_000 })
    const logs = page.locator('[data-testid="dashboard-panel"][data-panel="lines"]')
    await expect(logs.getByTestId('panel-skipped')).toContainText('a LogQL metric query draws numbers', { timeout: 30_000 })
    await expect(logs.getByTestId('logs-panel')).toHaveCount(0)
  })
})
