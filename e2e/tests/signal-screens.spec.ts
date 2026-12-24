import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// The dashboards module's signal screens (/metrics, /logs, /traces, /profiles): each is the Explore page held to one
// signal's store, listed in the sidebar only while the cluster has a source for it. With a source the screen draws
// Explore with no store picker; with none, an address opened by hand gets one grey line (`signal-off`), the sidebar
// entry is left out and no read of that signal's store is made. Profiles has its own screen with a profile store (a type list on opening, one render per
// run) and is the grey line alone without one. What the cluster has is stood in on the features and Prometheus status answers, so the
// checks need no store behind them and nothing on the cluster moves.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER (else E2E_CLICKPATH_CLUSTER, else "default"); it
// skips with the reason otherwise.

const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const PROM_STATUS = /\/api\/v1\/cluster\/prometheus\/status(\?|$)/
const STORE_READS = /(\/prometheus\/query_range|\/traces\/search|\/logsearch\/(query|search))/

interface Has { metrics: boolean; logs: boolean; traces: boolean; profiles?: boolean }

// Stand in what the cluster has: the features' log and trace stores for CLUSTER and the Prometheus switch and status.
async function standIn(page: Page, has: Has): Promise<void> {
  await page.route(FEATURES, async (route) => {
    const res = await route.fetch()
    const f = await res.json()
    await route.fulfill({
      response: res,
      json: {
        ...f,
        prometheus: { ...(f.prometheus ?? {}), enabled: has.metrics },
        logSearch: has.logs ? { ...(f.logSearch ?? {}), enabled: true, clusters: [CLUSTER], backend: 'loki' } : { enabled: false, clusters: [] },
        ...(has.profiles ? { profileStore: { enabled: true, clusters: [CLUSTER] } } : {}),
        traceStore: has.traces ? { ...(f.traceStore ?? {}), enabled: true, clusters: [CLUSTER], backend: 'tempo' } : { enabled: false, clusters: [] },
      },
    })
  })
  await page.route(PROM_STATUS, (route) => route.fulfill({ json: { available: has.metrics, source: has.metrics ? 'proxy' : 'none' } }))
}

const SCREENS = [
  { path: '/metrics', key: 'metrics', nav: 'nav-metrics' },
  { path: '/logs', key: 'logs', nav: 'nav-logs' },
  { path: '/traces', key: 'traces', nav: 'nav-traces' },
] as const

test.describe('signal screens', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  for (const s of SCREENS) {
    test(`${s.path} with a source draws Explore held to its signal, lists itself in the sidebar and reads nothing before a run`, async ({ page }) => {
      const reads: string[] = []
      page.on('request', (r) => { if (STORE_READS.test(new URL(r.url()).pathname)) reads.push(r.url()) })
      await standIn(page, { metrics: true, logs: true, traces: true })
      await page.goto(`${s.path}?cluster=${CLUSTER}`)
      await expect(page.getByTestId('explore-page')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('signal-off')).toHaveCount(0)
      await expect(page.getByTestId(s.nav)).toBeVisible()
      // a signal screen is held to its store: no store picker, and nothing is run until the person runs a query
      await expect(page.getByTestId('explore-store')).toHaveCount(0)
      await expect(page.getByTestId('explore-not-run')).toBeVisible()
      expect(reads, 'no read of the signal\'s store before a run').toEqual([])
    })

    test(`${s.path} with no source says so in one grey line, has no sidebar entry and reads nothing`, async ({ page }) => {
      const reads: string[] = []
      page.on('request', (r) => { if (STORE_READS.test(new URL(r.url()).pathname)) reads.push(r.url()) })
      const has: Has = { metrics: true, logs: true, traces: true }
      has[s.key] = false
      await standIn(page, has)
      await page.goto(`${s.path}?cluster=${CLUSTER}`)
      await expect(page.getByTestId('signal-off')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('explore-page')).toHaveCount(0)
      await expect(page.getByTestId('explore-run')).toHaveCount(0)
      await expect(page.getByTestId(s.nav)).toHaveCount(0)
      // the other signals stay in the sidebar
      for (const other of SCREENS.filter((o) => o.key !== s.key)) await expect(page.getByTestId(other.nav)).toBeVisible()
      expect(reads, 'no read of the missing signal\'s store').toEqual([])
    })
  }

  test('with no source at all every signal screen says so and the sidebar lists none of them', async ({ page }) => {
    await standIn(page, { metrics: false, logs: false, traces: false })
    for (const s of SCREENS) {
      await page.goto(`${s.path}?cluster=${CLUSTER}`)
      await expect(page.getByTestId('signal-off'), s.path).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId(s.nav), s.path).toHaveCount(0)
    }
  })

  test('/profiles without a profile store is the grey line alone, whatever else the cluster has, and the sidebar has no Profiles entry', async ({ page }) => {
    await standIn(page, { metrics: true, logs: true, traces: true })
    await page.goto(`/profiles?cluster=${CLUSTER}`)
    await expect(page.getByTestId('signal-off')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-page')).toHaveCount(0)
    await expect(page.getByTestId('nav-profiles')).toHaveCount(0)
  })

  test('/profiles with a profile store opens its screen, lists itself in the sidebar and reads no profile before a run', async ({ page }) => {
    await standIn(page, { metrics: true, logs: true, traces: true, profiles: true })
    const renders: string[] = []
    page.on('request', (r) => { if (new URL(r.url()).pathname.endsWith('/profiles/render')) renders.push(r.url()) })
    await page.route(/\/profiles\/types/, (route) => route.fulfill({ json: { types: [{ id: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', name: 'process_cpu' }] } }))
    await page.goto(`/profiles?cluster=${CLUSTER}`)
    await expect(page.getByTestId('profiles-screen')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('signal-off')).toHaveCount(0)
    await expect(page.getByTestId('nav-profiles')).toBeVisible()
    expect(renders, 'no render before a run').toEqual([])
  })

  test('a query in the address of /metrics runs on the screen and the address stays on /metrics', async ({ page }) => {
    await standIn(page, { metrics: true, logs: true, traces: true })
    const reads: string[] = []
    page.on('request', (r) => { if (new URL(r.url()).pathname.endsWith('/prometheus/query_range')) reads.push(r.url()) })
    await page.goto(`/metrics?${new URLSearchParams({ cluster: CLUSTER, expr: 'up', kind: 'timeseries', from: 'now-1h', to: 'now' })}`)
    await expect(page.getByTestId('explore-page')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThan(0)
    await expect(page).toHaveURL(/\/metrics\?/)
  })
})
