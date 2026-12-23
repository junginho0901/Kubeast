import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The chart changes of the dashboard 25 (DASH25 D-A): the tooltip beside the pointer and not over the newest samples, a pinned tooltip that
// lists every series and scrolls, and the "why is it empty" sentence that names a filter. Read only; the dashboards it makes are its own and
// are removed at the end. It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER and skips with the reason otherwise.

const MANY = Array.from({ length: 14 }, (_, i) => ({ ...prom(String.fromCharCode(65 + i), `vector(${i + 1})`), legend: `series-${i + 1}` }))

test.describe('dashboards 25 · chart', () => {
  let admin = ''
  let skip = ''
  const made: string[] = []
  const ids: Record<string, string> = {}
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const make = async (key: string, spec: Record<string, unknown>) => {
      const m = await createDashboard(request, admin, dashboardOf(`e2e-d25-${key}-${tag}`, `E2E d25 ${key} ${tag}`, { time: { from: 'now-1h', to: 'now' }, ...spec }), 'e2e d25 chart')
      made.push(m.id)
      ids[key] = m.id
    }
    await make('many', {
      panels: {
        wide: { kind: 'timeseries', title: 'Wide', queries: MANY, options: { legend: { showLegend: false }, tooltip: { mode: 'multi' } } },
        narrow: { kind: 'timeseries', title: 'Narrow', queries: MANY, options: { legend: { showLegend: false }, tooltip: { mode: 'multi' } } },
      },
      layout: { items: [{ panel: 'wide', x: 0, y: 0, w: 24, h: 9 }, { panel: 'narrow', x: 0, y: 9, w: 6, h: 6 }] },
    })
    // an empty panel because of a filter: the metric `up` has a job label, the filter names a job that is not there
    await make('empty', {
      panels: { up: { kind: 'timeseries', title: 'Up', queries: [prom('A', 'up')] } },
      layout: { items: [{ panel: 'up', x: 0, y: 0, w: 24, h: 8 }] },
    })
  })

  test.afterAll(async ({ request }) => {
    for (const id of made) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const view = async (page: Page, key: string, extra = '') => {
    await page.goto(`/dashboards/${ids[key]}?cluster=${CLUSTER}${extra}`)
    await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 20_000 })
  }
  const box = async (page: Page, panel: number) => {
    // the drawing area itself: the plot's box also holds the axes and the space right of the last sample
    const plot = page.getByTestId('timeseries-plot').nth(panel).locator('.u-over')
    await expect(plot).toBeVisible({ timeout: 20_000 })
    return (await plot.boundingBox())!
  }

  for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    test.describe(`${size.width}px`, () => {
      test.use({ viewport: size })

      test('SS-7 · pointing at the right end of the graph leaves the pointer uncovered and the box inside the window', async ({ page }) => {
        await view(page, 'many')
        const b = await box(page, 0)
        const at = { x: b.x + b.width - 8, y: b.y + b.height * 0.5 }
        await page.mouse.move(at.x - 20, at.y)
        await page.mouse.move(at.x, at.y)
        const readout = page.getByTestId('timeseries-readout').first()
        await expect(readout).toBeVisible()
        const r = (await readout.boundingBox())!
        // the pointer is outside the box, and the box is whole inside the window
        expect(at.x < r.x || at.x > r.x + r.width || at.y < r.y || at.y > r.y + r.height).toBe(true)
        expect(r.x).toBeGreaterThanOrEqual(0)
        expect(r.y).toBeGreaterThanOrEqual(0)
        expect(r.x + r.width).toBeLessThanOrEqual(size.width)
        expect(r.y + r.height).toBeLessThanOrEqual(size.height)
        // and it does not sit over the newest samples at the plot's top right, as it did
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
        const mid = (await readout.boundingBox())!
        expect(mid.x).toBeGreaterThan(b.x + b.width / 2 - 1)
      })

      test('SS-7 · a narrow panel does not cut the box: it is drawn on the window', async ({ page }) => {
        await view(page, 'many')
        const b = await box(page, 1)
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
        const readout = page.getByTestId('timeseries-readout').nth(0)
        await expect(readout).toBeVisible()
        const r = (await readout.boundingBox())!
        expect(r.width).toBeGreaterThan(0)
        expect(await readout.evaluate((el) => getComputedStyle(el).position)).toBe('fixed')
      })

      test('P13 · a click pins the tooltip with every series, the box scrolls to the last one, and it holds its place', async ({ page }) => {
        await view(page, 'many')
        const b = await box(page, 0)
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
        await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
        const readout = page.getByTestId('timeseries-readout').first()
        await expect(readout).toHaveAttribute('data-pinned', 'true')
        await expect(readout.locator('[data-series]')).toHaveCount(14)
        await expect(readout).toHaveAttribute('tabindex', '0')
        const last = readout.locator('[data-series]').last()
        await last.scrollIntoViewIfNeeded()
        await expect(last).toBeInViewport()
        // the mouse moves on: the box stays
        const before = (await readout.boundingBox())!
        await page.mouse.move(b.x + 20, b.y + 20)
        const after = (await readout.boundingBox())!
        expect(after.x).toBeCloseTo(before.x, 0)
        expect(after.y).toBeCloseTo(before.y, 0)
        // Escape lets it go (the pointer still over the graph, an unpinned box may stay)
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-testid="timeseries-readout"][data-pinned="true"]')).toHaveCount(0)
      })

      test('P13 · the keys pin it too: p pins, the arrow keys in the box scroll it and not the cursor', async ({ page }) => {
        await view(page, 'many')
        await box(page, 0)
        const plot = page.getByTestId('timeseries-plot').first()
        await plot.focus()
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('p')
        const readout = page.getByTestId('timeseries-readout').first()
        await expect(readout).toHaveAttribute('data-pinned', 'true')
        await readout.focus()
        const time = await readout.locator('div').first().textContent()
        await page.keyboard.press('End')
        expect(await readout.locator('div').first().textContent()).toBe(time)
      })
    })
  }

  test('SC-12 · a panel emptied by a filter says which filter, in a fixed sentence', async ({ page }) => {
    await view(page, 'empty', `&filter=${encodeURIComponent('job|=|kubeast-no-such-job')}`)
    const none = page.getByTestId('panel-no-data').first()
    await expect(none).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('why-empty-ask').first().click()
    await expect(page.getByTestId('why-empty-no-match')).toContainText('No series matches job = kubeast-no-such-job', { timeout: 20_000 })
  })
})
