import { readFileSync } from 'node:fs'
import { test, expect } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The table changes of the dashboard 25 (DASH25 D-G): the find box over a table of ten rows or more, the "no row matches" sentence with its clear
// button, and the panel menu's CSV, which holds every row the find and the filters leave, on every page, in the columns shown. The table lists the
// store's metric names (one row a name, far more than 200 on a store that holds a cluster's metrics). Read only; the dashboard it makes is its own
// and is removed at the end. It skips with the reason where the dashboards module is off.

test.describe('dashboards 25 · table', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const made = await createDashboard(request, admin, dashboardOf(`e2e-d25-table-${tag}`, `E2E d25 table ${tag}`, {
      time: { from: 'now-1h', to: 'now' },
      panels: { names: { kind: 'table', title: 'Names', queries: [prom('A', 'topk(250, count by (__name__) ({__name__=~".+"}))', true)], options: { pageSize: 10 } } },
      layout: { items: [{ panel: 'names', x: 0, y: 0, w: 24, h: 12 }] },
    }), 'e2e d25 table')
    id = made.id
  })

  test.afterAll(async ({ request }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('find narrows the rows, counts them, and the CSV holds every row found on every page', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    const find = page.getByTestId('table-find')
    await expect(find).toBeVisible({ timeout: 20_000 })
    const status = page.getByTestId('table-found')
    const total = Number(/of (\d+)|(\d+)줄 중|(\d+) rows/.exec((await status.textContent()) ?? '')?.slice(1).find(Boolean))
    expect(total).toBeGreaterThan(10)
    await find.fill('_total')
    await expect(status).not.toHaveText(new RegExp(`^${total} of`))
    const shown = Number(/^(\d+)/.exec((await status.textContent()) ?? '')?.[1])
    expect(shown).toBeGreaterThan(0)
    const download = page.waitForEvent('download')
    await page.getByTestId('panel-menu').first().click()
    await page.getByTestId('panel-menu-csv').click()
    const path = await (await download).path()
    const lines = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').trimEnd().split('\r\n')
    expect(lines.length - 1).toBe(shown)
    expect(lines.slice(1).every((l) => l.includes('_total'))).toBe(true)
  })

  test('no row matches: the sentence and a clear button that brings the table back', async ({ page }) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    const find = page.getByTestId('table-find')
    await expect(find).toBeVisible({ timeout: 20_000 })
    await find.fill('zzzz-no-such-metric-zzzz')
    await expect(page.getByTestId('table-no-match')).toBeVisible()
    await page.getByTestId('table-no-match').getByRole('button').click()
    await expect(page.getByTestId('table-no-match')).toHaveCount(0)
    await expect(find).toHaveValue('')
  })
})
