import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The legend of the bar chart, pie and histogram panels (0.9.0 legend-2): a click on a series name keeps that series and
// the bars, slices or bins of the others are no longer in the page, a second click brings them back, Ctrl or Cmd with a
// click hides one, and `P L` shows or hides the legend of a bar chart as it does a time series'.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER; it skips with the reason otherwise. The dashboard it
// makes is removed at the end.

test.describe('dashboards legend 2', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }: { request: APIRequestContext }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    // two value series (queries A and B) over one category; constants, so no install's series are needed
    const made = await createDashboard(request, admin, dashboardOf(`e2e-legend2-${tag}`, `E2E legend 2 ${tag}`, {
      time: { from: 'now-1h', to: 'now' },
      panels: {
        bars: { kind: 'barchart', title: 'Bars', queries: [prom('A', 'vector(3)', true), prom('B', 'vector(9)', true)], options: { orientation: 'vertical' } },
        one: { kind: 'barchart', title: 'One bar', queries: [prom('A', 'vector(3)', true)], options: { orientation: 'vertical' } },
        pie: { kind: 'piechart', title: 'Pie', queries: [{ ...prom('A', 'vector(1)', true), legend: 'one' }, { ...prom('B', 'vector(3)', true), legend: 'three' }] },
        hist: { kind: 'histogram', title: 'Hist', queries: [prom('A', 'vector(1)', true), prom('B', 'vector(7)', true)] },
        states: { kind: 'state-timeline', title: 'States', queries: [prom('A', 'vector(1)')] },
      },
      layout: { items: [{ panel: 'bars', x: 0, y: 0, w: 12, h: 8 }, { panel: 'one', x: 12, y: 0, w: 12, h: 8 }, { panel: 'pie', x: 0, y: 8, w: 12, h: 8 }, { panel: 'hist', x: 12, y: 8, w: 12, h: 8 }, { panel: 'states', x: 0, y: 16, w: 24, h: 8 }] },
    }), 'e2e legend 2')
    id = made.id
  })

  test.afterAll(async ({ request }: { request: APIRequestContext }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const open = async (page: Page) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('barchart-panel').first()).toBeVisible({ timeout: 20_000 })
  }

  test('a click on a bar chart legend name leaves the other series out of the page, and the second click brings them back', async ({ page }) => {
    await open(page)
    const first = page.getByTestId('barchart-panel').first()
    const bars = first.getByTestId('barchart-bar')
    const names = first.getByTestId('barchart-legend-name')
    await expect(bars).toHaveCount(2)
    await names.first().click()
    await expect(bars).toHaveCount(1)
    await expect(names.nth(1)).toHaveAttribute('aria-pressed', 'false')
    await names.first().click()
    await expect(bars).toHaveCount(2)
  })

  test('Ctrl or Cmd with a click hides one series and the colour mark shows it again', async ({ page }) => {
    await open(page)
    const first = page.getByTestId('barchart-panel').first()
    const bars = first.getByTestId('barchart-bar')
    await first.getByTestId('barchart-legend-name').nth(1).click({ modifiers: ['ControlOrMeta'] })
    await expect(bars).toHaveCount(1)
    await expect(first.getByTestId('barchart-legend-name').nth(1)).toHaveAttribute('aria-pressed', 'false')
    await first.getByTestId('barchart-legend-dot').nth(1).click()
    await expect(bars).toHaveCount(2)
    await expect(first.getByTestId('barchart-legend-name').nth(1)).not.toHaveAttribute('aria-pressed', 'false')
  })

  test('P L hides the legend of a bar chart and shows it again', async ({ page }) => {
    await open(page)
    const panel = page.getByTestId('barchart-panel').first()
    await panel.hover()
    await page.keyboard.press('p')
    await page.keyboard.press('l')
    await expect(panel.getByTestId('barchart-legend')).toHaveCount(0)
    await page.keyboard.press('p')
    await page.keyboard.press('l')
    await expect(panel.getByTestId('barchart-legend')).toHaveCount(1)
  })

  test('a bar chart of one series has a legend, and P L takes it away and brings it back', async ({ page }) => {
    await open(page)
    const panel = page.getByTestId('barchart-panel').nth(1)
    await expect(panel.getByTestId('barchart-legend-name')).toHaveCount(1)
    await panel.hover()
    await page.keyboard.press('p')
    await page.keyboard.press('l')
    await expect(panel.getByTestId('barchart-legend-name')).toHaveCount(0)
    await page.keyboard.press('p')
    await page.keyboard.press('l')
    await expect(panel.getByTestId('barchart-legend-name')).toHaveCount(1)
  })

  test('a pie legend click keeps one slice, whose share is the whole, and the second click brings the others back', async ({ page }) => {
    await open(page)
    const slices = page.getByTestId('piechart-slice')
    await expect(slices).toHaveCount(2)
    await page.getByTestId('piechart-legend-name').nth(1).click()
    await expect(slices).toHaveCount(1)
    await expect(slices.first()).toHaveAttribute('data-percent', '100.0')
    await page.getByTestId('piechart-legend-name').nth(1).click()
    await expect(slices).toHaveCount(2)
  })

  test('a histogram legend click leaves the other series\' bars out of the page, and the second click brings them back', async ({ page }) => {
    await open(page)
    const bars = page.getByTestId('histogram-bar')
    const before = await bars.count()
    expect(before).toBeGreaterThan(1)
    await page.getByTestId('histogram-legend-name').first().click()
    await expect(bars).toHaveCount(before - 1)
    await page.getByTestId('histogram-legend-name').first().click()
    await expect(bars).toHaveCount(before)
  })

  test('P L hides the legend of a state timeline and shows it again', async ({ page }) => {
    await open(page)
    const panel = page.getByTestId('dashboard-panel').filter({ hasText: 'States' })
    await expect(panel.getByTestId('state-legend')).toHaveCount(1)
    await panel.hover()
    await page.keyboard.press('p')
    await page.keyboard.press('l')
    await expect(panel.getByTestId('state-legend')).toHaveCount(0)
    await page.keyboard.press('p')
    await page.keyboard.press('l')
    await expect(panel.getByTestId('state-legend')).toHaveCount(1)
  })
})
