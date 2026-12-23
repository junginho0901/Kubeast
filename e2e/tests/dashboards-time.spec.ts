import { test, expect } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, spanOf, stamp, watchRangeReads } from './dashboards-ui-support'

// The dashboards module's time controls on the view: the range picker, a range in the address (relative, fixed, not
// readable), the Refresh button and the auto refresh. The window a panel reads is what its range query sends
// (/prometheus/query_range start, end, step; start and end are aligned to the step, so a window is held to the range
// within one step), so no series is needed.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else "default"; it skips with the reason
// otherwise. The auto refresh test waits for two ticks of 10 s, the least the module refreshes at.

test.describe('dashboard time', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const spec = {
      time: { from: 'now-1h', to: 'now' },
      panels: { ts: { kind: 'timeseries', title: 'Up', queries: [prom('A', 'up')] } },
      layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 24, h: 8 }] },
    }
    id = (await createDashboard(request, admin, dashboardOf(`e2e-time-${tag}`, `E2E time ${tag}`, spec), 'e2e time')).id
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  const view = (page: import('@playwright/test').Page, extra = '') => page.goto(`/dashboards/${id}?cluster=${CLUSTER}${extra}`)

  test("the saved range is read at load: a window of an hour and the line says it", async ({ page }) => {
    const reads = watchRangeReads(page)
    await view(page)
    await expect(page.getByTestId('dashboard-range')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThan(0)
    const r = reads[0]
    expect(Math.abs(spanOf(r) - 3600)).toBeLessThanOrEqual(r.step)
  })

  test('the range picker moves the window: the address, the line and the next query follow', async ({ page }) => {
    const reads = watchRangeReads(page)
    await view(page)
    await expect(page.getByTestId('dashboard-time-range')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThan(0)
    const before = reads.length
    const line = await page.getByTestId('dashboard-range').innerText()
    await page.getByTestId('dashboard-time-range').click()
    await page.getByRole('button', { name: 'Last 6h', exact: true }).click()
    await expect(page).toHaveURL(/[?&]from=now-6h(&|$)/)
    await expect(page).toHaveURL(/[?&]to=now(&|$)/)
    await expect(page.getByTestId('dashboard-range')).not.toHaveText(line)
    await expect.poll(() => reads.slice(before).some((r) => Math.abs(spanOf(r) - 21_600) <= r.step), { timeout: 30_000 }).toBe(true)
  })

  test('a fixed range in the address is read as those times, and the picker names it', async ({ page }) => {
    const to = Date.now() - 2 * 3_600_000
    const from = to - 30 * 60_000
    const reads = watchRangeReads(page)
    await view(page, `&from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`)
    await expect(page.getByTestId('dashboard-range')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThan(0)
    const r = reads[0]
    expect(Math.abs(spanOf(r) - 1800)).toBeLessThanOrEqual(r.step)
    expect(Math.abs(r.end - to / 1000)).toBeLessThanOrEqual(r.step)
    await expect(page.getByTestId('dashboard-time-range')).toHaveAttribute('aria-label', /Time range: .*to/)
  })

  test('a range that does not read is said, and no query is sent for it', async ({ page }) => {
    const reads = watchRangeReads(page)
    await view(page, '&from=nope&to=now')
    await expect(page.getByTestId('dashboard-range-invalid')).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(3000)
    expect(reads).toHaveLength(0)
  })

  test('Refresh reads again at once; an auto refresh of 10 s reads on its own; off stops it', async ({ page }) => {
    test.setTimeout(180_000)
    const reads = watchRangeReads(page)
    await view(page)
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThan(0)
    await page.waitForTimeout(2000)

    let n = reads.length
    await page.getByTestId('dashboard-refresh').click()
    await expect.poll(() => reads.length, { timeout: 15_000 }).toBeGreaterThan(n)

    await page.getByTestId('dashboard-refresh-choice').click()
    await page.getByRole('option', { name: 'Every 10s', exact: true }).click()
    await expect(page).toHaveURL(/[?&]refresh=10s(&|$)/)
    await page.waitForTimeout(1000)
    n = reads.length
    await expect.poll(() => reads.length, { timeout: 40_000, intervals: [1000] }).toBeGreaterThanOrEqual(n + 2)

    await page.getByTestId('dashboard-refresh-choice').click()
    await page.getByRole('option', { name: 'Auto refresh off', exact: true }).click()
    await expect(page).toHaveURL(/[?&]refresh=(&|$)/)
    await page.waitForTimeout(1500)
    n = reads.length
    await page.waitForTimeout(13_000)
    expect(reads.length, 'no read after the auto refresh was turned off').toBe(n)
  })

  test('a window that names now moves to the new now with Refresh', async ({ page }) => {
    test.setTimeout(75_000)
    const reads = watchRangeReads(page)
    await view(page)
    await expect.poll(() => reads.length, { timeout: 30_000 }).toBeGreaterThan(0)
    await page.waitForTimeout(2000)
    const n = reads.length
    await page.waitForTimeout(16_000)
    await page.getByTestId('dashboard-refresh').click()
    await expect.poll(() => reads.length, { timeout: 15_000 }).toBeGreaterThan(n)
    const last = reads[reads.length - 1]
    expect(last.end, 'the window moved to the new now').toBeGreaterThan(reads[0].end)
  })
})
