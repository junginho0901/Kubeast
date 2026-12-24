import { test, expect, type Page } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, ACT, CLUSTER, Made, bearer, login, moduleOff, stamp } from './dashboards-crud-support'

// "Fit height to content" in a real browser, where heights exist (the unit tests hold the choice of panels and rows only):
// text and tables give back the room they do not use and take it again, a chart keeps its saved height, also with the
// pointer on it, and the copies of a repeated row have their own heights. The queries need no seed (a constant, and the
// store's own metric names, of which any scraping Prometheus has more than thirty); it skips when the module is off or no
// Prometheus answers.

const made = new Made()
// n grid rows of 30 px with 8 px between
const rows = (n: number) => n * 38 - 8
// n rows of a table: the n metric names of the store with the most series
const many = (n: number | string) => `topk(${n}, count by (__name__) ({__name__!=""}))`

test.describe('dashboards: a panel fits its height to its content', () => {
  let admin = ''
  let skip = ''
  let id = ''

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const probe = await request.get('/api/v1/cluster/prometheus/query', { headers: bearer(admin), params: { cluster: CLUSTER, query: 'vector(1)' }, failOnStatusCode: false })
    if (!probe.ok() || (await probe.json()).available !== true) {
      skip = `no Prometheus answers for ${CLUSTER}`
      return
    }
    const fit = { autoHeight: true }
    const prom = (expr: string, instant = false) => [{ refId: 'A', store: 'prometheus', expr, instant }]
    const env = await made.dashboard(request, admin, {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name: `e2e-fit-${stamp()}`, title: `E2E fit height ${stamp()}`, scope: { cluster: CLUSTER } },
      spec: {
        time: { from: 'now-1h', to: 'now' },
        variables: [{ name: 'n', kind: 'custom', multi: true, includeAll: true, options: [{ text: '1', value: '1' }, { text: '30', value: '30' }], current: { text: 'All', value: '$__all' } }],
        panels: {
          text: { kind: 'text', title: 'One line', ext: fit, options: { mode: 'markdown', content: 'one line' } },
          chart: { kind: 'timeseries', title: 'Chart', ext: fit, queries: prom('vector(1)') },
          small: { kind: 'table', title: 'One row', ext: fit, queries: prom('vector(1)', true) },
          long: { kind: 'table', title: 'Many rows', ext: fit, queries: prom(many(30), true) },
          // one copy lists one row, the other thirty
          copy: { kind: 'table', title: 'Top $n', ext: fit, queries: prom(many('$n'), true) },
        },
        layout: {
          items: [
            { panel: 'text', x: 0, y: 0, w: 12, h: 12 }, { panel: 'chart', x: 12, y: 0, w: 12, h: 8 },
            { panel: 'small', x: 0, y: 12, w: 12, h: 12 }, { panel: 'long', x: 12, y: 12, w: 12, h: 12 },
          ],
          rows: [{ title: 'Copy $n', y: 24, repeat: 'n', items: [{ panel: 'copy', x: 0, y: 0, w: 24, h: 12 }] }],
        },
      },
    })
    id = env.dashboard.metadata.id
  })

  test.afterAll(async ({ request }) => {
    if (admin) await made.clean(request)
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  // a repeated copy is drawn under `<panel>#<value>`
  const panel = (page: Page, name: string) => page.locator(`[data-testid="dashboard-panel"]:is([data-panel="${name}"], [data-panel^="${name}#"])`)
  const height = async (page: Page, name: string, nth = 0) => Math.round((await panel(page, name).nth(nth).boundingBox())?.height ?? 0)

  async function open(page: Page, more = '') {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}${more}`)
    await expect(panel(page, 'chart').getByTestId('timeseries-panel')).toBeVisible(ACT)
    await expect(panel(page, 'long').getByTestId('table-panel-row').first()).toBeVisible(ACT)
  }

  test('text and tables give room back, a chart keeps its height, repeated copies differ', async ({ page }) => {
    await open(page)
    await expect.poll(() => height(page, 'text'), ACT).toBe(rows(3))
    await expect.poll(() => height(page, 'small'), ACT).toBeLessThanOrEqual(rows(4))
    expect(await height(page, 'chart')).toBe(rows(8))
    // more rows than the saved height holds: the panel grows, up to 40 rows
    await expect.poll(() => height(page, 'long'), ACT).toBeGreaterThan(rows(12))
    expect(await height(page, 'long')).toBeLessThanOrEqual(rows(40))

    await panel(page, 'copy').nth(1).scrollIntoViewIfNeeded()
    await expect.poll(() => height(page, 'copy', 1), ACT).toBeGreaterThan(rows(12))
    await panel(page, 'copy').nth(0).scrollIntoViewIfNeeded()
    await expect.poll(() => height(page, 'copy', 0), ACT).toBeLessThanOrEqual(rows(4))
    expect(await height(page, 'copy', 1)).toBeGreaterThan(rows(12))

    // the pointer's tooltip is no content of the panel
    await panel(page, 'chart').scrollIntoViewIfNeeded()
    await panel(page, 'chart').getByTestId('timeseries-panel').hover()
    await page.waitForTimeout(500)
    expect(await height(page, 'chart')).toBe(rows(8))
  })

  test('a table narrowed by its find box shrinks, and grows again when the box is cleared', async ({ page }) => {
    await open(page)
    await expect.poll(() => height(page, 'long'), ACT).toBeGreaterThan(rows(12))
    const full = await height(page, 'long')
    await panel(page, 'long').getByTestId('table-find').fill('no-such-row')
    await expect.poll(() => height(page, 'long'), ACT).toBeLessThan(rows(12))
    await panel(page, 'long').getByTestId('table-find').fill('')
    await expect.poll(() => height(page, 'long'), ACT).toBe(full)
    // the same height a second later: the measure does not go round
    await page.waitForTimeout(1_000)
    expect(await height(page, 'long')).toBe(full)
  })

  test('a kiosk fits the same way', async ({ page }) => {
    await open(page, '&kiosk=1')
    await expect.poll(() => height(page, 'text'), ACT).toBe(rows(3))
    expect(await height(page, 'chart')).toBe(rows(8))
  })
})
