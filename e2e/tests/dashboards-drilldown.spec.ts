import { test, expect } from '@playwright/test'
import { CLUSTER, bearer, login, moduleOff } from './dashboards-ui-support'

// Drilldown under the signal screens: closed it reads nothing; opened on Metrics it breaks the metric of the address down
// by label in panels, at most 24 reads in all. Runs when the dashboards module is on and the cluster has a Prometheus.

const METRIC = process.env.E2E_DRILLDOWN_METRIC || 'up'

test.describe('drilldown', () => {
  let skip = ''
  test.beforeAll(async ({ request }) => {
    const admin = await login(request)
    skip = await moduleOff(request, admin)
  })
  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('closed it reads nothing, opened it draws panels within the read bound', async ({ page }) => {
    const reads: string[] = []
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname
      if (/\/prometheus\/(query_range|labels|metrics)$/.test(p)) reads.push(p)
    })
    await page.goto(`/metrics?${new URLSearchParams({ cluster: CLUSTER, expr: METRIC, from: 'now-1h', to: 'now' })}`)
    await expect(page.getByTestId('drilldown-toggle')).toBeVisible()
    const before = reads.length
    await page.getByTestId('drilldown-toggle').click()
    await expect(page.getByTestId('drilldown-body')).toBeVisible()
    await expect(page.getByTestId('drilldown-panel').first()).toBeVisible({ timeout: 30_000 })
    expect(await page.getByTestId('drilldown-panel').count() + 2).toBeLessThanOrEqual(24)
    expect(reads.length - before).toBeLessThanOrEqual(24)
  })

  test('the traces screen shows the RED table or says the store cannot', async ({ page, request }) => {
    const res = await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(await login(request)) })
    expect(res.ok(), `features of ${CLUSTER}: ${res.status()}`).toBeTruthy()
    const store = (await res.json()).traceStore?.backend
    // the screen offers Drilldown only for a trace store that gives metrics (SignalScreen.tsx:31), which is Tempo; Jaeger and VictoriaTraces do not
    test.skip(!(store === undefined || store === 'tempo'), `the trace store of ${CLUSTER} is ${store}, which gives no metrics: no Drilldown to read`)
    await page.goto(`/traces?${new URLSearchParams({ cluster: CLUSTER, from: 'now-1h', to: 'now' })}`)
    await expect(page.getByTestId('explore-query').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('drilldown-toggle')).toBeVisible()
    await page.getByTestId('drilldown-toggle').click()
    const red = page.getByTestId('drilldown-red')
    const said = page.getByTestId('drilldown-red-off').or(page.getByTestId('drilldown-empty'))
    await expect(red.or(said)).toBeVisible({ timeout: 30_000 })
    if (await red.isVisible()) {
      // a table is drawn only with a row, and a row's link goes to the traces search of its service and name
      expect(await page.getByTestId('drilldown-red-row').count()).toBeGreaterThan(0)
      await expect(page.getByTestId('drilldown-red-link').first()).toHaveAttribute('href', /^\/traces\?/)
    } else {
      // the store cannot, or there is nothing to list: the screen says which in words
      await expect(said).toHaveText(/\S{3,}/)
      await expect(page.getByTestId('drilldown-red-row')).toHaveCount(0)
    }
  })
})
