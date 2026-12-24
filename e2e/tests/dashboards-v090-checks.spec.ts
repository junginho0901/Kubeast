import AxeBuilder from '@axe-core/playwright'
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { CLUSTER, bearer, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The 0.9.0 checks that were left for a hand look on the last test machine, written as tests: the value menu's keys and
// re-click (X1 X2 X4 P4 P5), the variable row at 1024 (X3), touch (X5), plot drag (X6), a long series list (X7), the pie
// legend (X8), notes and alert lane (X10), the head of the view (P6), the legend with a cursor (PX-G6), the six transform
// forms (X-8), the AI's refused query line (Q1 R3) and the query box help (HX-G1). What a test cannot judge (a picture, the
// log panel, the alert card, four colour modes) is in kubeast/raw/20261213/v090-e2ekit/SHOOT-LIST.md.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER; it skips with the reason otherwise. The panels that
// need the install's own series (pods, many series) fail when the series are not there; nothing else skips. The AI request is
// a stand-in. The dashboards it makes are removed at the end.

const SIZES = [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]
const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const ASSIST = /\/api\/v1\/ai\/screen-assist(\?|$)/
const LINKS = [{ title: 'Runbook A', url: 'https://example.com/a' }, { title: 'Runbook B', url: 'https://example.com/b' }]
const q = (refId: string, expr: string, legend?: string, instant = false) => ({ ...prom(refId, expr, instant), ...(legend ? { legend } : {}) })

interface Active { tag: string; role: string | null; inMenu: boolean; external: string | null; index: number; label: string; testid: string | null }
const active = (page: Page): Promise<Active | null> => page.evaluate(() => {
  const e = document.activeElement
  if (!e || e === document.body) return null
  return { tag: e.tagName, role: e.getAttribute('role'), inMenu: !!e.closest('[role="menu"]'), external: e.getAttribute('data-external'), index: Array.from(document.querySelectorAll('*')).indexOf(e), label: `${e.getAttribute('href') ?? ''}|${(e.textContent ?? '').trim()}`, testid: e.getAttribute('data-testid') }
})
// the open menus: the page head keeps its closed "more" list in the page, hidden
const menus = (page: Page) => page.locator('[role="menu"]:not([hidden])')
// the menu a legend or table row's button opens
const rowMenu = (page: Page) => page.getByTestId('value-menu')
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.describe('dashboards 0.9.0 checks', () => {
  let admin = ''
  let skip = ''
  const made: string[] = []
  const ids: Record<string, string> = {}
  const tag = stamp()

  async function make(request: APIRequestContext, key: string, spec: Record<string, unknown>) {
    const m = await createDashboard(request, admin, dashboardOf(`e2e-v090-${key}-${tag}`, `E2E v090 ${key} ${tag}`, { time: { from: 'now-1h', to: 'now' }, ...spec }), 'e2e v090')
    made.push(m.id)
    ids[key] = m.id
  }
  const view = async (page: Page, key: string, extra = '') => {
    await page.goto(`/dashboards/${ids[key]}?cluster=${CLUSTER}${extra}`)
    await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 20_000 })
  }

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    // a timeseries and a stat whose series carry two outside links and no console labels: the menu holds only links
    await make(request, 'links', {
      panels: {
        ts: { kind: 'timeseries', title: 'Outside links', queries: [q('A', 'vector(1)', 'one')], fieldDefaults: { links: LINKS }, options: { legend: { displayMode: 'table', placement: 'bottom', calcs: ['lastNotNull'] } } },
        st: { kind: 'stat', title: 'Outside stat', queries: [q('A', 'vector(1)', 'one', true)], fieldDefaults: { links: LINKS } },
      },
      layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 12, h: 8 }, { panel: 'st', x: 12, y: 0, w: 6, h: 8 }] },
    })
    // the alert lane is drawn only for a dashboard that asks for it; apart from `links` so its panels keep their place
    await make(request, 'lane', {
      ext: { 'kubeast.alertLane': { enabled: true } },
      panels: { a: { kind: 'timeseries', title: 'Lane', queries: [q('A', 'vector(1)', 'one')] } },
      layout: { items: [{ panel: 'a', x: 0, y: 0, w: 24, h: 8 }] },
    })
    // series that name pods: the legend's chips open the console's Pod
    await make(request, 'pods', {
      panels: { pods: { kind: 'timeseries', title: 'Pods', queries: [q('A', 'topk(3, kube_pod_info)')], options: { legend: { displayMode: 'table', placement: 'bottom', calcs: ['lastNotNull'] } } } },
      layout: { items: [{ panel: 'pods', x: 0, y: 0, w: 12, h: 8 }] },
    })
    // many variables, so the row is wider than 1024
    const variables = Array.from({ length: 14 }, (_, i) => ({ name: `v${i}`, label: `Variable number ${i} with a long label`, kind: 'custom', options: [{ text: `value-${i}-long-text`, value: `v${i}` }], current: { text: `value-${i}-long-text`, value: `v${i}` } }))
    await make(request, 'vars', {
      variables,
      panels: { a: { kind: 'timeseries', title: 'A', queries: [q('A', 'vector(1)', 'one')] } },
      layout: { items: [{ panel: 'a', x: 0, y: 0, w: 24, h: 8 }] },
    })
    // five short names and a right legend with a cursor column, three distinct constants
    await make(request, 'legend', {
      panels: {
        right: { kind: 'timeseries', title: 'Right legend', queries: [q('A', 'vector(1.23)', 'p50'), q('B', 'vector(45.6)', 'p90'), q('C', 'vector(789)', 'p99')], options: { legend: { displayMode: 'table', placement: 'right', calcs: ['lastNotNull'] } } },
        below: { kind: 'timeseries', title: 'Below legend', queries: ['p50', 'p75', 'p90', 'p95', 'p99'].map((n, i) => q(String.fromCharCode(65 + i), `vector(${i + 1})`, n)), options: { legend: { displayMode: 'list', placement: 'bottom' } } },
      },
      layout: { items: [{ panel: 'right', x: 0, y: 0, w: 14, h: 9 }, { panel: 'below', x: 14, y: 0, w: 10, h: 9 }] },
    })
    await make(request, 'many', {
      panels: { many: { kind: 'timeseries', title: 'Many series', queries: [q('A', 'topk(250, {__name__=~"kube_.+"})')], options: { legend: { displayMode: 'table', placement: 'right', calcs: ['lastNotNull'] } } } },
      layout: { items: [{ panel: 'many', x: 0, y: 0, w: 24, h: 12 }] },
    })
    await make(request, 'pie', {
      panels: { pie: { kind: 'piechart', title: 'By namespace', queries: [q('A', 'count by (namespace) (kube_pod_info)', undefined, true)] } },
      layout: { items: [{ panel: 'pie', x: 0, y: 0, w: 12, h: 9 }] },
    })
    await make(request, 'pievals', {
      panels: { pie: { kind: 'piechart', title: 'By namespace with values', queries: [q('A', 'count by (namespace) (kube_pod_info)', undefined, true)], options: { legend: { values: ['value', 'percent'] } } } },
      layout: { items: [{ panel: 'pie', x: 0, y: 0, w: 12, h: 9 }] },
    })
    // a table, for the transform forms and the AI line: Prometheus gives it several fields
    await make(request, 'table', {
      panels: { t: { kind: 'table', title: 'Table T', queries: [q('A', 'up', undefined, true)] } },
      layout: { items: [{ panel: 't', x: 0, y: 0, w: 24, h: 9 }] },
    })
    // three panels in an auto grid whose columns share the whole width
    await make(request, 'auto3', {
      panels: Object.fromEntries(['a', 'b', 'c'].map((k) => [k, { kind: 'timeseries', title: k, queries: [q('A', 'vector(1)', 'one')] }])),
      layout: { auto: { maxColumns: 3, columnWidthMode: 'narrow' }, items: ['a', 'b', 'c'].map((panel, i) => ({ panel, x: i * 8, y: 0, w: 8, h: 8 })) },
    })
  })

  test.afterAll(async ({ request }) => {
    for (const id of made) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const legendTrigger = (page: Page) => page.getByTestId('timeseries-legend').getByTestId('timeseries-row-menu').first()

  for (const size of SIZES) {
    test.describe(`${size.width} wide`, () => {
      test.use({ viewport: size })

      test(`P5 · the legend's ⋯ is reached by keys: outline, first item, arrows, Escape back to the trigger, expanded flips, 12px items`, async ({ page }) => {
        await view(page, 'links')
        const trigger = legendTrigger(page)
        await expect(trigger).toBeAttached({ timeout: 20_000 })
        await page.keyboard.press('Tab') // the last input is the keyboard, so focus() draws the focus ring
        await trigger.focus()
        await expect(trigger).toBeFocused()
        const ring = await trigger.evaluate((el) => { const s = getComputedStyle(el); return { width: s.outlineWidth, style: s.outlineStyle, opacity: s.opacity } })
        expect(ring.style).not.toBe('none')
        expect(ring.width).toBe('2px')
        expect(Number(ring.opacity)).toBe(1)
        await expect(trigger).toHaveAttribute('aria-expanded', 'false')
        await page.keyboard.press('Enter')
        await expect(trigger).toHaveAttribute('aria-expanded', 'true')
        await expect(menus(page)).toHaveCount(1)
        await expect(rowMenu(page)).toBeVisible()
        const first = await active(page)
        expect(first?.role).toBe('menuitem')
        expect(first?.inMenu).toBe(true)
        const items = rowMenu(page).getByRole('menuitem')
        expect(await items.count()).toBeGreaterThanOrEqual(2)
        const sizes = await items.evaluateAll((els) => els.map((e) => getComputedStyle(e).fontSize))
        expect(new Set(sizes)).toEqual(new Set(['12px']))
        await page.keyboard.press('ArrowDown')
        expect((await active(page))?.index).not.toBe(first?.index)
        await page.keyboard.press('Escape')
        await expect(menus(page)).toHaveCount(0)
        await expect(trigger).toBeFocused()
        await expect(trigger).toHaveAttribute('aria-expanded', 'false')
        expect(await noOverflow(page)).toBe(true)
      })

      test('X1 · a second click on the legend ⋯ closes its menu', async ({ page }) => {
        await view(page, 'links')
        const trigger = legendTrigger(page)
        await trigger.click()
        await expect(menus(page)).toHaveCount(1)
        await expect(rowMenu(page)).toBeVisible()
        await expect(trigger).toHaveAttribute('aria-expanded', 'true')
        await trigger.click()
        await expect(menus(page)).toHaveCount(0)
        await expect(trigger).toHaveAttribute('aria-expanded', 'false')
      })

      test('X1 · a second click on the stat tile closes its menu', async ({ page }) => {
        await view(page, 'links')
        const tile = page.getByTestId('stat-tile-menu').first()
        await expect(tile).toBeVisible({ timeout: 20_000 })
        await tile.click()
        await expect(page.getByTestId('stat-tile-menu-list')).toHaveCount(1)
        await expect(tile).toHaveAttribute('aria-expanded', 'true')
        await tile.click()
        await expect(page.getByTestId('stat-tile-menu-list')).toHaveCount(0)
        await expect(tile).toHaveAttribute('aria-expanded', 'false')
      })

      test('X2 · a menu of outside links only: Enter puts the focus on a link in the menu, arrows move, Escape closes', async ({ page }) => {
        await view(page, 'links')
        const trigger = legendTrigger(page)
        await trigger.focus()
        await page.keyboard.press('Enter')
        await expect(menus(page)).toHaveCount(1)
        await expect(rowMenu(page)).toBeVisible()
        const first = await active(page)
        expect(first?.inMenu).toBe(true)
        expect(first?.tag).toBe('A')
        expect(first?.role).toBe('menuitem')
        expect(first?.external).toBe('true')
        await page.keyboard.press('ArrowDown')
        const second = await active(page)
        expect(second?.inMenu).toBe(true)
        expect(second?.label).not.toBe(first?.label)
        await page.keyboard.press('ArrowUp')
        expect((await active(page))?.label).toBe(first?.label)
        await page.keyboard.press('Escape')
        await expect(menus(page)).toHaveCount(0)
        await expect(trigger).toBeFocused()
      })

      test('X2 · clicking an outside link closes the menu', async ({ page, context }) => {
        await view(page, 'links')
        await context.route('https://example.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }))
        await legendTrigger(page).click()
        const popup = page.waitForEvent('popup', { timeout: 10_000 })
        await rowMenu(page).getByRole('menuitem').first().click()
        await popup
        await expect(menus(page)).toHaveCount(0)
      })

      test('X4 · Tab from an open menu lands where Tab from the trigger lands', async ({ page }) => {
        await view(page, 'links')
        const trigger = legendTrigger(page)
        await trigger.focus()
        await page.keyboard.press('Tab')
        const expected = await active(page)
        expect(expected).not.toBeNull()
        await page.keyboard.press('Shift+Tab')
        await expect(trigger).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(menus(page)).toHaveCount(1)
        await expect(rowMenu(page)).toBeVisible()
        await page.keyboard.press('Tab')
        await expect(menus(page)).toHaveCount(0)
        expect((await active(page))?.index).toBe(expected?.index)
      })

      test('X3 · many variables wrap inside the controls row and the page has no sideways scroll', async ({ page }) => {
        await view(page, 'vars')
        await expect(page.getByTestId('dashboard-variables')).toBeVisible({ timeout: 20_000 })
        // no panel uses these 14, so the bar folds them behind one button: open it, then all 14 are in the row being measured
        await page.getByTestId('dashboard-variables-unused').click()
        await expect(page.locator('[data-testid^="dashboard-variable-v"]')).toHaveCount(14)
        const m = await page.evaluate(() => ({
          variables: document.querySelector('[data-testid="dashboard-variables"]')!.scrollWidth,
          controls: document.querySelector('[data-testid="dashboard-controls"]')!.clientWidth,
        }))
        expect(m.variables).toBeLessThanOrEqual(m.controls)
        expect(await noOverflow(page)).toBe(true)
      })

      test('PX-G6 · a right legend shows the cursor column; its values are the tooltip values; the legend keeps its width', async ({ page }) => {
        await view(page, 'legend')
        const panel = page.getByTestId('timeseries-panel').first()
        const plot = panel.getByTestId('timeseries-plot')
        await expect(plot).toBeVisible({ timeout: 20_000 })
        const legend = panel.getByTestId('timeseries-legend')
        const side = await panel.getByTestId('timeseries-body').getAttribute('data-legend-side')
        const before = (await legend.boundingBox())!.width
        const b = (await plot.boundingBox())!
        await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5)
        await expect(panel.getByTestId('timeseries-legend-cursor-head')).toBeVisible()
        const head = await panel.getByTestId('timeseries-legend-cursor-head').evaluate((el) => getComputedStyle(el).fontSize)
        expect(head).toBe('12px')
        // per series name: the cursor cell of its legend row, and its row in the tooltip
        const cells = await legend.evaluate((el) => Object.fromEntries(Array.from(el.querySelectorAll('tr'))
          .map((tr) => [tr.querySelector('button span.truncate')?.textContent ?? '', (tr.querySelector('[data-at-cursor="true"]')?.textContent ?? '').trim()] as [string, string])
          .filter(([name, value]) => name !== '' && value !== '')))
        const readout = await panel.getByTestId('timeseries-readout').evaluate((el) => Object.fromEntries(Array.from(el.querySelectorAll('div.flex'))
          .map((row) => [row.querySelector('span.truncate')?.textContent ?? '', (row.lastElementChild?.textContent ?? '').trim()] as [string, string])))
        expect(Object.keys(cells).sort()).toEqual(['p50', 'p90', 'p99'])
        for (const [name, want] of [['p50', '1.23'], ['p90', '45.6'], ['p99', '789']]) {
          expect(cells[name], `legend cell of ${name}`).toContain(want)
          expect(readout[name], `tooltip row of ${name}`).toBe(cells[name])
        }
        if (size.width === 1440) expect(side).toBe('right')
        if (side === 'right') expect(Math.abs((await legend.boundingBox())!.width - before)).toBeLessThanOrEqual(1)
      })

      test('PF-M1 4-5 · short names fit the legend; five series below keep the plot at 60% of the body or more', async ({ page }) => {
        await view(page, 'legend')
        const legends = page.getByTestId('timeseries-legend')
        await expect(legends.first()).toBeVisible({ timeout: 20_000 })
        for (const l of await legends.all()) {
          const [scroll, client] = await l.evaluate((el) => [el.scrollWidth, el.clientWidth])
          expect(scroll).toBeLessThanOrEqual(client + 1)
        }
        const below = page.getByTestId('dashboard-panel').filter({ hasText: 'Below legend' }).getByTestId('timeseries-body')
        await expect(below).toHaveAttribute('data-legend-side', 'below')
        const [plot, body] = await below.evaluate((el) => [el.querySelector('[data-testid="timeseries-plot"]')!.getBoundingClientRect().height, el.getBoundingClientRect().height])
        expect(plot / body).toBeGreaterThanOrEqual(0.6)
      })

      test('X10 · the notes box opens full width under the controls row', async ({ page }) => {
        await view(page, 'links')
        const toggle = page.getByTestId('dashboard-notes-toggle')
        await expect(toggle).toBeVisible({ timeout: 20_000 })
        // the controls row is measured before the box opens: the box is drawn inside that row's element (order-last, full width)
        const c0 = (await page.getByTestId('dashboard-controls').boundingBox())!
        await toggle.click()
        const box = page.getByTestId('dashboard-notes-panel')
        await expect(box).toBeVisible()
        const c = (await page.getByTestId('dashboard-controls').boundingBox())!
        const n = (await box.boundingBox())!
        expect(n.y).toBeGreaterThanOrEqual(c0.y + c0.height - 1)
        expect(n.y).toBeLessThanOrEqual(c0.y + c0.height + 32)
        expect(n.width).toBeGreaterThanOrEqual(c.width - 2)
      })

      test('X10 · the alert lane starts folded', async ({ page }) => {
        await view(page, 'lane')
        const lane = page.getByTestId('dashboard-alert-lane-toggle')
        await expect(lane).toBeVisible({ timeout: 30_000 })
        await expect(lane).toHaveAttribute('aria-expanded', 'false')
      })
    })
  }

  test('P6 · 1440: the first panel starts within 210px, the controls row is 40px or less, the range line is in the page head, an empty clip note is out of the flow', async ({ page }) => {
    await page.setViewportSize(SIZES[0])
    await view(page, 'links')
    await expect(page.getByTestId('dashboard-range')).toBeVisible()
    const top = (await page.getByTestId('dashboard-panel').first().boundingBox())!.y
    expect(top).toBeLessThanOrEqual(210)
    const controls = page.getByTestId('dashboard-controls')
    await expect(controls).toBeVisible()
    expect((await controls.boundingBox())!.height).toBeLessThanOrEqual(40)
    await expect(page.locator('.page-head').getByTestId('dashboard-range')).toHaveCount(1)
    const note = page.getByTestId('dashboard-clip-note')
    if (await note.count()) {
      if (((await note.innerText()) ?? '').trim() === '') expect(await note.evaluate((el) => getComputedStyle(el).position)).toBe('absolute')
    }
  })

  test('P4 · a series that names a pod: the legend ⋯ opens in one click and a chip opens the Pod', async ({ page }) => {
    await view(page, 'pods')
    // no skip: a missing ⋯ is a failure (the machine must hold kube_pod_info series, or the chip calculation is broken)
    const panel = page.getByTestId('timeseries-panel').first()
    await expect(panel).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('panel-no-data'), 'kube_pod_info gave this panel no series').toHaveCount(0)
    const trigger = legendTrigger(page)
    await expect(trigger).toBeAttached({ timeout: 20_000 })
    await trigger.click()
    const chip = page.getByTestId('timeseries-row-chip').filter({ hasText: /Pod/ }).first()
    await expect(chip).toBeVisible()
    expect(await chip.getAttribute('aria-label')).toMatch(/Pod/)
    await chip.click()
    await expect(page).toHaveURL(/detail=Pod(%2F|\/)/, { timeout: 10_000 })
  })

  test('P7 · an open menu has no colour-contrast or required-children problem', async ({ page }) => {
    await view(page, 'links')
    await legendTrigger(page).click()
    await expect(menus(page)).toHaveCount(1)
    await expect(rowMenu(page)).toBeVisible()
    const result = await new AxeBuilder({ page }).withRules(['color-contrast', 'aria-required-children']).include('[data-testid="value-menu"]').analyze()
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  })

  // the three shares and the two gaps are exactly the grid's width: rounding must not push the third one down
  test('an auto grid of three keeps three columns at odd window widths', async ({ page }) => {
    await view(page, 'auto3')
    const grid = page.locator('[data-testid="dashboard-grid"][data-auto-grid]')
    for (const width of [1281, 1283, 1367, 1439]) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(() => grid.evaluate((g) => new Set(Array.from(g.children, (c) => (c as HTMLElement).offsetTop)).size + ':' + g.children.length), { message: `one row at ${width}` }).toBe('1:3')
    }
  })

  test('X6 · a 3px drag on a line opens the menu and does not zoom; a 6px drag zooms and opens no menu', async ({ page }) => {
    await view(page, 'links')
    const plot = page.getByTestId('timeseries-plot').first()
    await expect(plot).toBeVisible()
    const b = (await plot.boundingBox())!
    const x = b.x + b.width * 0.5
    let lineY: number | null = null
    for (let y = 8; y < b.height - 8; y += 4) {
      await page.mouse.move(x, b.y + y)
      if (await page.getByTestId('timeseries-point-hint').count()) { lineY = b.y + y; break }
    }
    expect(lineY, 'no point of the line was found under the pointer').not.toBeNull()
    const range = () => page.getByTestId('dashboard-range').innerText()
    const was = { range: await range(), url: page.url() }
    await page.mouse.move(x, lineY!)
    await page.mouse.down()
    await page.mouse.move(x + 3, lineY!, { steps: 3 })
    await page.mouse.up()
    await expect(menus(page)).toHaveCount(1)
    await expect(page.getByTestId('timeseries-point-menu')).toBeVisible()
    expect(await range()).toBe(was.range)
    expect(page.url()).toBe(was.url)
    await page.keyboard.press('Escape')
    await expect(menus(page)).toHaveCount(0)
    await page.mouse.move(x, lineY!)
    await page.mouse.down()
    await page.mouse.move(x + 6, lineY!, { steps: 6 })
    await page.mouse.up()
    await expect(menus(page)).toHaveCount(0)
    await expect.poll(async () => (await range()) !== was.range || page.url() !== was.url, { timeout: 10_000 }).toBe(true)
  })

  test('X7 · a panel of 200 series or more: moving over the plot for a second makes no long task over 250ms', async ({ page }) => {
    await page.addInitScript(() => {
      ;(window as any).__long = []
      try { new PerformanceObserver((l) => { for (const e of l.getEntries()) (window as any).__long.push(e.duration) }).observe({ type: 'longtask', buffered: false }) } catch { /* not supported */ }
    })
    await view(page, 'many')
    const panel = page.getByTestId('timeseries-panel').first()
    await expect(panel).toBeVisible({ timeout: 30_000 })
    const series = Number(await panel.getAttribute('data-series'))
    expect(series, 'this panel needs 200 series or more').toBeGreaterThanOrEqual(200)
    const b = (await panel.getByTestId('timeseries-plot').boundingBox())!
    await page.evaluate(() => { (window as any).__long.length = 0 })
    const start = Date.now()
    for (let i = 0; Date.now() - start < 1000; i++) await page.mouse.move(b.x + 10 + ((i * 13) % (b.width - 20)), b.y + b.height / 2)
    const long: number[] = await page.evaluate(() => (window as any).__long)
    expect(Math.max(0, ...long)).toBeLessThanOrEqual(250)
  })

  for (const [key, what] of [['pie', 'names only'], ['pievals', 'with value and percent']] as const) {
    test(`X8 · 1024 pie legend (${what}): a row is 24px or less, its colour dot is on the name's line, and the value and ⋯ stay on that line`, async ({ page }) => {
      await page.setViewportSize(SIZES[1])
      await view(page, key)
      const rows = page.getByTestId('piechart-legend-row')
      // no skip: a pie with no slice rows is a failure (the machine must hold kube_pod_info series, or the legend is broken)
      await expect(rows.first()).toBeAttached({ timeout: 20_000 })
      for (const r of await rows.all()) {
        const m = await r.evaluate((el) => {
          const dot = el.querySelector('[aria-hidden="true"]')!.getBoundingClientRect()
          const name = el.querySelector('[title]')?.getBoundingClientRect() ?? dot
          const mono = Array.from(el.querySelectorAll('.font-mono')).map((n) => n.getBoundingClientRect())
          const rowBox = el.getBoundingClientRect()
          return { height: rowBox.height, dotTop: dot.top, nameTop: name.top, monoOnLine: mono.every((b) => b.top >= rowBox.top - 1 && b.bottom <= rowBox.bottom + 1), monoCut: Array.from(el.querySelectorAll('.font-mono')).some((n) => n.scrollWidth > n.clientWidth + 1) }
        })
        expect(m.height).toBeLessThanOrEqual(24)
        expect(Math.abs(m.dotTop - m.nameTop)).toBeLessThanOrEqual(6)
        expect(m.monoOnLine).toBe(true)
        expect(m.monoCut).toBe(false)
      }
    })
  }

  test.describe('touch', () => {
    test.use({ hasTouch: true, isMobile: true })

    test('X5 · without a hover, the ⋯ is drawn at full opacity', async ({ page }) => {
      await view(page, 'links')
      expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true)
      const trigger = legendTrigger(page)
      await expect(trigger).toBeAttached({ timeout: 20_000 })
      expect(await trigger.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1)
    })
  })

  test('X-8 · the six transform forms: each opens, one control changes its options, and Before/after shows both tables', async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize(SIZES[0])
    await page.goto(`/dashboards/${ids.table}/edit?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
    await page.locator('[data-testid="layout-box"][data-panel="t"]').getByTestId('layout-edit').click()
    await expect(page.getByTestId('panel-editor')).toBeVisible()
    const section = page.getByTestId('panel-transforms')
    if ((await section.getAttribute('open')) === null) await section.locator('summary').click()
    const add = async (label: string) => {
      await page.getByTestId('xform-add').click()
      await page.getByRole('option', { name: label, exact: true }).click()
    }
    const steps = page.getByTestId('xform-step')

    await add('Reduce')
    await expect(page.getByTestId('xform-reduce')).toBeVisible()
    // the default calculation is lastNotNull, so `last` starts unpressed and the click must press it
    const lastBtn = page.getByTestId('xform-reducer-last')
    await expect(lastBtn).toHaveAttribute('aria-pressed', 'false')
    await lastBtn.click()
    await expect(lastBtn).toHaveAttribute('aria-pressed', 'true')

    await add('Organize fields')
    await expect(page.getByTestId('xform-organize')).toBeVisible()
    // the field's name is the one span with a title; the switch before it draws spans of its own with no words
    const names = () => page.getByTestId('xform-organize-row').evaluateAll((rows) => rows.map((r) => r.querySelector('span[title]')?.getAttribute('title') ?? ''))
    const order = await names()
    // Reduce leaves the field column and a column per calculation, so there is an order to change
    expect(order.length).toBeGreaterThanOrEqual(2)
    expect(order.every((n) => n !== '')).toBe(true)
    expect(new Set(order).size).toBe(order.length)
    await page.getByTestId('xform-organize-row').nth(1).locator('button', { hasText: '↑' }).click()
    const moved = await names()
    expect(moved[0]).toBe(order[1])
    expect(moved[1]).toBe(order[0])

    await add('Merge')
    await expect(page.getByTestId('xform-merge')).toBeVisible()

    await add('Add field from calculation')
    await expect(page.getByTestId('xform-calc')).toBeVisible()
    await page.getByTestId('xform-calc-alias').fill('total')
    await page.getByTestId('xform-calc-alias').blur()
    await expect(page.getByTestId('xform-calc-alias')).toHaveValue('total')
    // the committed alias shows in the calc step's After table (the field's own state is not the proof)
    const calcStep = steps.filter({ has: page.getByTestId('xform-calc') })
    await calcStep.getByTestId('xform-before-after-toggle').click()
    await expect(calcStep.getByTestId('xform-after')).toContainText('total', { timeout: 10_000 })
    await calcStep.getByTestId('xform-before-after-toggle').click()

    await add('Filter data by values')
    await expect(page.getByTestId('xform-filter')).toBeVisible()
    const filterRows = page.getByTestId('xform-filter').locator(':scope > div')
    const before = await filterRows.count()
    await page.getByTestId('xform-filter-add').click()
    await expect(filterRows).toHaveCount(before + 1)

    await add('Sort by')
    await expect(page.getByTestId('xform-sort')).toBeVisible()
    const sortsBefore = await page.getByTestId('xform-sort').locator('button').count()
    await page.getByTestId('xform-sort-add').click()
    expect(await page.getByTestId('xform-sort').locator('button').count()).toBeGreaterThan(sortsBefore)

    await expect(steps).toHaveCount(6)
    for (const step of await steps.all()) {
      await step.getByTestId('xform-before-after-toggle').click()
      await expect(step.getByTestId('xform-before')).toBeVisible()
      await expect(step.getByTestId('xform-after')).toBeVisible()
      await expect(step.getByTestId('field-problem')).toHaveCount(0)
    }
    await page.getByTestId('panel-editor-discard').click()
  })

  test.describe('the AI stand-in and the query box', () => {
    async function aiOn(page: Page, answers: string[]) {
      const asked: unknown[] = []
      await page.route(FEATURES, async (route) => {
        const res = await route.fetch()
        const f = await res.json()
        await route.fulfill({ response: res, json: { ...f, ai: { ...(f.ai ?? {}), enabled: true } } })
      })
      let n = 0
      await page.route(ASSIST, (route) => {
        asked.push(route.request().postDataJSON())
        const expr = answers[Math.min(n++, answers.length - 1)]
        return route.fulfill({ json: { say: `Try ${expr}`, actions: [{ id: 'set_query', args: { ref_id: 'A', expr } }], ask: [], dropped: [], tries: n, model: 'stub-model' } })
      })
      return asked
    }
    const openTable = async (page: Page) => {
      await page.goto(`/dashboards/${ids.table}/edit?cluster=${CLUSTER}`)
      await expect(page.getByTestId('dashboard-editor')).toBeVisible({ timeout: 20_000 })
      await page.locator('[data-testid="layout-box"][data-panel="t"]').getByTestId('layout-edit').click()
      await expect(page.getByTestId('panel-editor')).toBeVisible()
      await page.getByTestId('panel-builder-0-mode-code').click()
      await expect(page.getByTestId('panel-builder-0-code')).toBeVisible()
    }

    test('Q1 R3 · a stand-in AI proposes sum( and the panel says it refused it, and the query stays', async ({ page }) => {
      const asked = await aiOn(page, ['sum(', 'sum(up)'])
      await openTable(page)
      const code = page.getByTestId('panel-builder-0-code')
      // the grammar parser is read once the editor's first check has ended; a refusal is only made after that
      await code.locator('.monaco-editor').first().waitFor({ timeout: 30_000 })
      await expect(page.getByTestId('explore-query-checking')).toHaveCount(0, { timeout: 20_000 })
      const was = await code.getAttribute('data-value')
      await expect(page.getByTestId('ai-panel')).toBeVisible({ timeout: 20_000 })
      await page.getByTestId('ai-text').fill('count the targets')
      await page.getByTestId('ai-write-query').click()
      await expect(page.getByTestId('ai-syntax-refused')).toBeVisible({ timeout: 20_000 })
      await expect(code).toHaveAttribute('data-value', was ?? '')
      expect(asked).toHaveLength(1)
      // a good proposal after it clears the line and goes in
      await page.getByTestId('ai-write-query').click()
      await expect(page.getByTestId('ai-syntax-refused')).toHaveCount(0, { timeout: 20_000 })
      await expect(code).toHaveAttribute('data-value', 'sum(up)', { timeout: 20_000 })
      expect(asked).toHaveLength(2)
    })

    test('M1 · Good on an Explore AI answer says where it is counted, and Admin > AI usage counts one more for that task', async ({ page }) => {
      const marks = async () => {
        const res = await page.request.get('/api/v1/dashboards/ai-feedback/summary', { headers: bearer(admin) })
        expect(res.ok(), `summary: ${res.status()}`).toBeTruthy()
        const rows: Array<{ task: string; up: number }> = (await res.json()).rows
        return rows.filter((r) => r.task === 'write_query').reduce((n, r) => n + r.up, 0)
      }
      const before = await marks()
      await aiOn(page, ['sum(up)'])
      await page.goto(`/explore?cluster=${CLUSTER}`)
      await expect(page.getByTestId('explore-ai')).toBeVisible({ timeout: 20_000 })
      await page.getByTestId('explore-ai-text').fill('count the targets')
      await page.getByTestId('explore-ai-write').click()
      await expect(page.getByTestId('explore-ai-say')).toBeVisible({ timeout: 30_000 })
      await page.getByTestId('ai-mark-up').click()
      await expect(page.getByTestId('ai-mark-thanks')).toContainText('Counted in Admin › AI usage')
      expect(await marks()).toBe(before + 1)
      await page.goto('/admin/ai-usage')
      await expect(page.getByTestId('ai-usage-dash-marks')).toContainText('Write query', { timeout: 20_000 })
    })

    for (const size of SIZES) {
      test(`HX-G1 · ${size.width} wide: the query box help opens with the keys and the grammar line, inside the page, and closes again`, async ({ page }) => {
        await page.setViewportSize(size)
        await page.goto(`/explore?${new URLSearchParams({ cluster: CLUSTER, store: 'prometheus' })}`)
        const toggle = page.getByTestId('explore-keys-toggle')
        await expect(toggle).toBeVisible({ timeout: 30_000 })
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await toggle.click()
        const pop = page.getByTestId('explore-keys')
        await expect(pop).toBeVisible()
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        expect((await page.getByTestId('explore-grammar-help').innerText()).trim().length).toBeGreaterThan(0)
        const b = (await pop.boundingBox())!
        expect(b.x).toBeGreaterThanOrEqual(0)
        expect(b.x + b.width).toBeLessThanOrEqual(size.width)
        expect(await noOverflow(page)).toBe(true)
        await toggle.click()
        await expect(pop).toHaveCount(0)
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      })
    }
  })
})
