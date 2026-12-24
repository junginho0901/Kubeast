import { test, expect, type Page } from '@playwright/test'
import { expectQuery } from './helpers/queryBox'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'
import { leaveOutUnlessKit } from './kit-flag'

// The Traces screen's grouped views (/traces): Exceptions and three External calls tabs, each one TraceQL metrics query
// that a press puts in the Explore box and runs through the address (store=tempo, expr, kind=timeseries). They show only
// for a trace store that answers TraceQL metrics (Tempo); with another trace backend, or no trace store, the screen has
// no tabs. Nothing is read before a press. The trace store is stood in on the features answer, so the tabs and the
// address are checked without a Tempo behind them; the read a press makes is Explore's own and is covered there.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER (else E2E_CLICKPATH_CLUSTER, else "default"); it
// skips with the reason otherwise.

const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const TABS = ['exceptions', 'externalRate', 'externalErrors', 'externalP95', 'messagingRate', 'messagingP95'] as const

async function traceStore(page: Page, backend: 'tempo' | 'jaeger' | 'none'): Promise<void> {
  await page.route(FEATURES, async (route) => {
    const res = await route.fetch()
    const f = await res.json()
    await route.fulfill({
      response: res,
      json: { ...f, traceStore: backend === 'none' ? { enabled: false, clusters: [] } : { ...(f.traceStore ?? {}), enabled: true, clusters: [CLUSTER], backend } },
    })
  })
}

// the four queries are in the "Preset queries" menu of the box's tools; open it when it is shut
async function openPresets(page: Page): Promise<void> {
  const toggle = page.getByTestId('explore-presets-toggle')
  await expect(toggle).toBeVisible({ timeout: 20_000 })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
}

// The menu is open and holds the store's example queries (the proof it is open and drawn), and none of Tempo's tabs: the tabs are drawn
// inside the menu only, so a count taken with the menu shut would be 0 for Tempo too.
async function expectExamplesWithoutTabs(page: Page, label: string): Promise<void> {
  await openPresets(page)
  await expect(page.getByTestId('explore-presets'), label).toBeVisible()
  await expect.poll(() => page.locator('[data-testid^="explore-example-"]').count(), { message: `${label}: example queries in the open menu` }).toBeGreaterThan(0)
  await expect(page.locator('[data-testid^="trace-tab-"]'), label).toHaveCount(0)
}

test.describe('traces screen: the grouped views', () => {
  let skip = ''

  test.beforeAll(async ({ request }) => {
    skip = await moduleOff(request, await login(request))
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('with a Tempo store the six tabs show, none is chosen and nothing has run', async ({ page }) => {
    await traceStore(page, 'tempo')
    await page.goto(`/traces?cluster=${CLUSTER}`)
    await openPresets(page)
    for (const id of TABS) {
      await expect(page.getByTestId(`trace-tab-${id}`), id).toBeVisible()
      await expect(page.getByTestId(`trace-tab-${id}`), id).not.toHaveAttribute('aria-current', 'true')
    }
    await expect(page.getByTestId('explore-not-run')).toBeVisible()
  })

  test('a press puts the tab\'s TraceQL metrics query in the address and the box, marks the tab and runs it', async ({ page }) => {
    await traceStore(page, 'tempo')
    await page.goto(`/traces?cluster=${CLUSTER}`)
    await openPresets(page)
    await page.getByTestId('trace-tab-exceptions').click()
    await expect(page).toHaveURL(/[?&]store=tempo(&|$)/)
    await expect(page).toHaveURL(/[?&]kind=timeseries(&|$)/)
    const expr = new URL(page.url()).searchParams.get('expr') as string
    expect(expr).toContain('event:name = "exception"')
    expect(expr).toContain('rate()')
    await expectQuery(page, expr)
    await openPresets(page)
    await expect(page.getByTestId('trace-tab-exceptions')).toHaveAttribute('aria-current', 'true')
    await expect(page.getByTestId('explore-not-run')).toHaveCount(0, { timeout: 20_000 })
  })

  test('each tab asks its own query, and a press on another tab moves the mark and replaces the query', async ({ page }) => {
    await traceStore(page, 'tempo')
    await page.goto(`/traces?cluster=${CLUSTER}`)
    const seen = new Set<string>()
    for (const id of TABS) {
      await openPresets(page)
      await page.getByTestId(`trace-tab-${id}`).click()
      await openPresets(page)
      await expect(page.getByTestId(`trace-tab-${id}`)).toHaveAttribute('aria-current', 'true')
      await expect.poll(() => new URL(page.url()).searchParams.get('expr') ?? '').not.toBe('')
      const expr = new URL(page.url()).searchParams.get('expr') as string
      expect(seen.has(expr), `${id} has a query of its own`).toBe(false)
      seen.add(expr)
      for (const other of TABS.filter((o) => o !== id)) await expect(page.getByTestId(`trace-tab-${other}`)).not.toHaveAttribute('aria-current', 'true')
    }
    expect(seen.size).toBe(TABS.length)
    expect([...seen].some((e) => e.includes('quantile_over_time(duration, .95)'))).toBe(true)
  })

  test('the range and the cluster of the address stay when a tab is pressed', async ({ page }) => {
    await traceStore(page, 'tempo')
    await page.goto(`/traces?${new URLSearchParams({ cluster: CLUSTER, from: 'now-6h', to: 'now' })}`)
    await openPresets(page)
    await page.getByTestId('trace-tab-externalRate').click()
    await expect(page).toHaveURL(/[?&]from=now-6h(&|$)/)
    await expect(page).toHaveURL(new RegExp(`[?&]cluster=${CLUSTER}(&|$)`))
  })

  test('a trace store that is not Tempo has no tabs, and the screen still opens', async ({ page }) => {
    await traceStore(page, 'jaeger')
    await page.goto(`/traces?cluster=${CLUSTER}`)
    await expect(page.getByTestId('explore-page')).toBeVisible({ timeout: 20_000 })
    // explore-presets-toggle is each store's example-query menu now (3b87cfa09), so it is there for any store: the tabs are what Tempo alone has
    await expectExamplesWithoutTabs(page, 'jaeger')
  })

  test('no trace store: the grey line, no tabs, and no query is made', async ({ page }) => {
    await traceStore(page, 'none')
    const searches: string[] = []
    page.on('request', (r) => { if (new URL(r.url()).pathname.endsWith('/traces/search')) searches.push(r.url()) })
    await page.goto(`/traces?cluster=${CLUSTER}`)
    await expect(page.getByTestId('signal-off')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('explore-presets-toggle')).toHaveCount(0)
    await expect(page.getByTestId('explore-page')).toHaveCount(0)
    expect(searches).toEqual([])
  })

  test('the tabs are not on the Metrics and Logs screens', async ({ page }) => {
    await traceStore(page, 'tempo')
    for (const path of ['/metrics', '/logs']) {
      await page.goto(`${path}?cluster=${CLUSTER}`)
      await page.waitForLoadState('networkidle')
      // a screen whose store is off or not connected says so (signal-off) and draws no Explore box; the run script says the stores are on with E2E_SIGNAL_LINKS=1, and then that screen fails
      if (leaveOutUnlessKit('E2E_SIGNAL_LINKS', (await page.getByTestId('signal-off').count()) > 0 ? `${path}: the store is off or not connected (signal-off)` : '')) continue
      // the example-query menu (explore-presets-toggle) is on every Explore screen; the tabs are Tempo's and only on /traces
      await expectExamplesWithoutTabs(page, path)
    }
  })
})
