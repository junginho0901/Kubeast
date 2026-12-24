import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'

// The rest of the dashboards module's click paths, over the seed of the clickpath kit (seed.py plan/once/run), where
// signal-links.spec.ts has its own Job: the trace drawer (?trace=, close, a trace that is not there, a trace of 10 000
// spans cut by the store and drawn as a window of rows), a span's metrics link (④) and Pod link (⑤) from the drawer, the Pod drawer's
// Traces button (⑦) and a time series panel's exemplar that opens its trace (⑥), then the drawer's address, history and
// parameter rules, the span lines link asked once, and the exemplar summary and keys.
//
// It runs when E2E_CLICKPATH_IDS names the seed's ids.json, the dashboards module and signal links (auto) are on for
// E2E_CLICKPATH_CLUSTER and the cluster's trace store is on. It skips with the reason otherwise.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = process.env.E2E_CLICKPATH_CLUSTER || 'default'
const IDS_FILE = process.env.E2E_CLICKPATH_IDS || ''
const STORE_MAX_SPANS = 300 // services/k8s-service-go/internal/traces/tempo.go:52 MaxTraceSpans
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

function countRequests(page: Page, pathEnd: string, only: (u: URL) => boolean = () => true): { count: number } {
  const seen = { count: 0 }
  page.on('request', (r) => {
    const u = new URL(r.url())
    if (u.pathname.endsWith(pathEnd) && only(u)) seen.count++
  })
  return seen
}

interface Ids { namespaces: string[]; fixed: Record<string, string>; big: string; old: string; pods: Record<string, Record<string, string>> }

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

test.describe('click paths over the seed', () => {
  let admin = ''
  let skip = ''
  let ids: Ids
  let dashboardId = ''

  test.beforeAll(async ({ request }) => {
    if (!IDS_FILE) {
      skip = 'runs over the seed: set E2E_CLICKPATH_IDS to the seed ids.json (seed.py plan)'
      return
    }
    ids = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids
    admin = await login(request)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    const lines = await (await request.get(`/api/v1/obs/logsearch/status?${new URLSearchParams({ cluster: CLUSTER, link: 'lines' })}`, { headers: bearer(admin) })).json()
    if (!features.modules?.enabled?.includes('dashboards') || !features.traceStore?.clusters?.includes(CLUSTER) || lines.signalLinks?.mode !== 'auto') {
      skip = `the dashboards module, the trace store of ${CLUSTER} and signal links in auto mode must be on`
      return
    }
    const dashboard = {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name: `e2e-exemplar-${Date.now().toString(36)}`, title: 'E2E exemplar', scope: { cluster: CLUSTER } },
      spec: {
        time: { from: 'now-1h', to: 'now' },
        panels: { ts: { kind: 'timeseries', title: 'Latency', queries: [{ refId: 'A', store: 'prometheus', expr: 'sum by (service) (rate(ds_seed_request_seconds_bucket[2m]))', exemplar: true }] } },
        layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 24, h: 10 }] },
      },
    }
    const made = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard, visibility: 'private', message: 'e2e exemplar' } })
    expect(made.ok(), await made.text()).toBeTruthy()
    dashboardId = (await made.json()).dashboard.metadata.id
  })

  test.afterAll(async ({ request }) => {
    if (admin && dashboardId) await request.delete(`/api/v1/dashboards/${dashboardId}`, { headers: bearer(admin), failOnStatusCode: false })
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('the trace drawer opens a trace by its address, closes with the address back, and says a missing trace is missing', async ({ page }) => {
    const ns = ids.namespaces[0]
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.fixed[ns] })}`)
    const fall = page.getByTestId('trace-waterfall')
    await expect(fall).toHaveAttribute('data-trace', ids.fixed[ns], { timeout: 30_000 })
    await expect(page.getByTestId('trace-span-row').first()).toBeVisible()
    await page.getByTestId('trace-drawer-close').click()
    await expect(page.getByTestId('trace-waterfall')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.has('trace')).toBe(false)

    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: randomBytes(16).toString('hex') })}`)
    await expect(page.getByTestId('trace-view-not-found')).toBeVisible({ timeout: 30_000 })
  })

  test('a trace of 10 000 spans says the store kept 300 of 10 000, and the waterfall is a window of those 300 rows whose last End reaches', async ({ page }) => {
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.big })}`)
    const rows = page.getByTestId('trace-span-row')
    await expect(rows.first()).toHaveAttribute('aria-setsize', String(STORE_MAX_SPANS), { timeout: 25_000 })
    expect(await rows.count(), 'the rows in view, not all').toBeLessThan(STORE_MAX_SPANS)
    // the trace store's answer is cut at 300 spans (k8s-service traces.MaxTraceSpans), and each of them has a row
    await expect(page.getByTestId('trace-truncated')).toContainText(new RegExp(`first ${STORE_MAX_SPANS} of 10,?000 spans`))
    await expect(page.getByTestId('trace-more')).toHaveCount(0)
    await rows.first().locator('button[data-row-button]').focus()
    await page.keyboard.press('End')
    await expect(rows.last()).toHaveAttribute('aria-posinset', String(STORE_MAX_SPANS))
  })

  test('a trace whose spans began more than 6 hours ago opens with its three spans', async ({ page }) => {
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.old })}`)
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', ids.old, { timeout: 30_000 })
    await expect(page.getByTestId('trace-span-row')).toHaveCount(3)
  })

  test("a span's metrics link lists its queries and opens one in Explore; its Pod link opens the Pod drawer", async ({ page }) => {
    const ns = ids.namespaces[0]
    const pod = ids.pods[ns]['ds-seed-front']
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.fixed[ns] })}`)
    await page.getByTestId('trace-spans').getByText('GET /cart').first().click()
    const links = page.getByTestId('span-links')
    await links.getByTestId('span-link-spanToMetrics').click()
    await expect(links.getByTestId('span-link-metrics-menu')).toBeVisible({ timeout: 20_000 })
    const queries = links.getByTestId('span-link-metric-query')
    expect(await queries.count()).toBeGreaterThan(0)
    await queries.first().click()
    await expect(page).toHaveURL(/\/explore\?/, { timeout: 20_000 })
    await expect(page.getByTestId('explore-page')).toBeVisible()
    // the query is the span's own: its service (ds-seed-front) is in the expression (TraceQL by service, or cAdvisor by its pod)
    expect(new URL(page.url()).searchParams.get('expr')).toContain('ds-seed-front')

    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.fixed[ns] })}`)
    await page.getByTestId('trace-spans').getByText('GET /cart').first().click()
    await page.getByTestId('span-link-spanToPod').click()
    await expect(page).toHaveURL(new RegExp(`detail=Pod(%2F|/)${ns}(%2F|/)${pod}`), { timeout: 20_000 })
    // the Pod drawer is open (PodInfo.tsx:402 draws the status tile)
    await expect(page.getByTestId('pod-drawer-status')).toBeVisible({ timeout: 20_000 })
  })

  test("the Pod drawer's Traces button asks for the service's traces and opens them in Explore", async ({ page }) => {
    const ns = ids.namespaces[0]
    const pod = ids.pods[ns]['ds-seed-front']
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, detail: `Pod/${ns}/${pod}` })}`)
    await page.getByTestId('pod-traces-kubeast').click()
    await expect(page).toHaveURL(/\/explore\?/, { timeout: 20_000 })
    const q = new URL(page.url()).searchParams
    expect(q.get('store')).toBe('tempo')
    // podToTraces: {resource.service.name = "<service>" && resource.k8s.namespace.name = "<ns>"} (signalLinks podToTraces)
    expect(q.get('expr')).toContain('ds-seed-front')
    expect(q.get('expr')).toContain(ns)
  })

  test("a time series panel's exemplar opens its trace in the trace drawer", async ({ page }) => {
    test.skip(!dashboardId, 'the dashboard was not made')
    await page.goto(`/dashboards/${dashboardId}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('timeseries-panel')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('panel-menu').click()
    await page.getByTestId('panel-menu-table').click()
    await expect(page.getByTestId('panel-exemplar-table')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('exemplar-open').first().click()
    await expect(page).toHaveURL(/[?&]trace=[0-9a-f]+/, { timeout: 20_000 })
    // the drawer holds the very trace the exemplar named (TraceWaterfall.tsx:38 data-trace)
    const opened = new URL(page.url()).searchParams.get('trace') as string
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', opened, { timeout: 30_000 })
  })

  test('a trace is read only when ?trace= is set, over any module screen, and closing keeps every other parameter', async ({ page }) => {
    const ns = ids.namespaces[0]
    const reads = countRequests(page, '/traces/trace')
    await page.goto(`/dashboards?${new URLSearchParams({ cluster: CLUSTER, e2e: 'keep' })}`)
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId('trace-drawer')).toHaveCount(0)
    expect(reads.count).toBe(0)

    await page.goto(`/dashboards?${new URLSearchParams({ cluster: CLUSTER, e2e: 'keep', trace: ids.fixed[ns] })}`)
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', ids.fixed[ns], { timeout: 30_000 })
    expect(reads.count).toBeGreaterThan(0)
    await page.getByTestId('trace-drawer-close').click()
    await expect(page.getByTestId('trace-drawer')).toHaveCount(0)
    const kept = new URL(page.url()).searchParams
    expect(kept.get('e2e')).toBe('keep')
    expect(kept.has('trace')).toBe(false)
  })

  test('closing the trace drawer adds one history entry, and Back opens the same trace again', async ({ page }) => {
    const ns = ids.namespaces[0]
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER })}`)
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.fixed[ns] })}`)
    await expect(page.getByTestId('trace-waterfall')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('trace-drawer-close').click()
    await expect(page.getByTestId('trace-drawer')).toHaveCount(0)

    await page.goBack()
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', ids.fixed[ns], { timeout: 30_000 })
    await page.goBack()
    await expect(page.getByTestId('trace-drawer')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.has('trace')).toBe(false)
  })

  test('a trace parameter that is not 1 to 32 hex digits opens no drawer and reads no trace', async ({ page }) => {
    const ns = ids.namespaces[0]
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.fixed[ns] })}`)
    await expect(page.getByTestId('trace-drawer')).toBeVisible({ timeout: 30_000 })

    const reads = countRequests(page, '/traces/trace')
    for (const bad of ['not-a-trace-id', `${ids.fixed[ns]}0`, '']) {
      await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: bad })}`)
      await page.waitForLoadState('networkidle')
      await expect(page.getByTestId('trace-drawer')).toHaveCount(0)
      expect(reads.count).toBe(0)
    }
  })

  test('?detail= and ?trace= open together and close on their own', async ({ page }) => {
    const ns = ids.namespaces[0]
    const pod = ids.pods[ns]['ds-seed-front']
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, detail: `Pod/${ns}/${pod}`, trace: ids.fixed[ns] })}`)
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', ids.fixed[ns], { timeout: 30_000 })
    await expect(page.getByTestId('pod-drawer-status')).toBeVisible({ timeout: 20_000 })

    await page.getByTestId('trace-drawer-close').click()
    await expect(page.getByTestId('trace-drawer')).toHaveCount(0)
    await expect(page.getByTestId('pod-drawer-status')).toBeVisible()
    const left = new URL(page.url()).searchParams
    expect(left.has('trace')).toBe(false)
    expect(left.get('detail')).toBe(`Pod/${ns}/${pod}`)
  })

  test("a span's lines link is asked of the pool once, on the click, not when the span opens", async ({ page }) => {
    const ns = ids.namespaces[0]
    const asks = countRequests(page, '/logsearch/status', (u) => u.searchParams.get('link') === 'spanToLogs')
    await page.goto(`/?${new URLSearchParams({ cluster: CLUSTER, trace: ids.fixed[ns] })}`)
    await page.getByTestId('trace-spans').getByText('GET /cart').first().click()
    const button = page.getByTestId('span-link-spanToLogs')
    await expect(button).toBeVisible({ timeout: 20_000 })
    // A fixed window with no spanToLogs request: waitForRequest times out (rejects) only if none was made.
    await expect(
      page.waitForRequest((r) => r.url().includes('link=spanToLogs'), { timeout: 1_500 }),
    ).rejects.toThrow()
    expect(asks.count).toBe(0)
    await button.click()
    await expect(page.getByTestId('span-link-approximate').or(page.getByTestId('explore-page')).first()).toBeVisible({ timeout: 20_000 })
    expect(asks.count).toBe(1)
  })

  test('a span that names no trace ID gets its Pod\'s lines over its time, marked approximate', async ({ request }) => {
    const ns = ids.namespaces[0]
    const pod = ids.pods[ns]['ds-seed-front']
    const params = new URLSearchParams({
      cluster: CLUSTER, link: 'spanToLogs', spanId: randomBytes(8).toString('hex'), name: 'GET /cart', service: 'ds-seed-front', namespace: ns, pod,
      start: new Date(Date.now() - 60_000).toISOString(), durationMs: '150',
    })
    const res = await request.get(`/api/v1/obs/logsearch/status?${params}`, { headers: bearer(admin) })
    expect(res.status(), await res.text()).toBe(200)
    const logs = (await res.json()).link.logs
    expect(logs.on, logs.reason).toBe(true)
    expect(logs.approximate).toBe(true)
    expect(logs.filter).toBe('none')
    expect(logs.query).toContain(pod)
    expect(Date.parse(logs.end) - Date.parse(logs.start)).toBe(150 + 4000)
  })

  test("a time series panel says how many exemplars it draws, and its table lists as many", async ({ page }) => {
    test.skip(!dashboardId, 'the dashboard was not made')
    await page.goto(`/dashboards/${dashboardId}?cluster=${CLUSTER}`)
    const plot = page.getByTestId('timeseries-panel')
    await expect(plot).toBeVisible({ timeout: 30_000 })
    await expect(plot).not.toHaveAttribute('data-exemplars', '0', { timeout: 30_000 })
    const drawn = Number(await plot.getAttribute('data-exemplars'))
    expect(drawn).toBeGreaterThan(0)
    await expect(page.getByRole('group', { name: 'Latency' })).toHaveAccessibleDescription(drawn === 1 ? /1 exemplar drawn as a point\./ : new RegExp(`${drawn} exemplars drawn as points\\.`))

    await page.getByTestId('panel-menu').click()
    await page.getByTestId('panel-menu-table').click()
    await expect(page.getByTestId('exemplar-open')).toHaveCount(drawn, { timeout: 30_000 })
  })

  test("the keys [ and ] move between a panel's exemplars, Escape hides the one shown and Enter opens its trace", async ({ page }) => {
    test.skip(!dashboardId, 'the dashboard was not made')
    await page.goto(`/dashboards/${dashboardId}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('timeseries-panel')).not.toHaveAttribute('data-exemplars', '0', { timeout: 30_000 })
    const plot = page.getByRole('group', { name: 'Latency' })
    await plot.focus()
    await expect(page.getByTestId('exemplar-box')).toHaveCount(0)
    await page.keyboard.press(']')
    const box = page.getByTestId('exemplar-box')
    await expect(box).toBeVisible()
    const first = await box.textContent()
    test.skip(Number(await page.getByTestId('timeseries-panel').getAttribute('data-exemplars')) < 2, 'the panel draws fewer than two exemplars')
    await page.keyboard.press(']')
    await expect(box).not.toHaveText(first as string)
    await page.keyboard.press('[')
    await expect(box).toHaveText(first as string)
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)

    await page.keyboard.press(']')
    await expect(box).toBeVisible()
    const traceId = (await box.getAttribute('data-trace')) as string
    expect(traceId).toMatch(/^[0-9a-f]+$/)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`[?&]trace=${traceId}`), { timeout: 20_000 })
    await expect(page.getByTestId('trace-waterfall')).toHaveAttribute('data-trace', traceId, { timeout: 30_000 })
  })
})
