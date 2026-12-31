import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Locator } from '@playwright/test'
import { colorMode, commonChecks, edgedWords, insideViewport, noSideScroll, onTop, tabTo, WIDTHS } from './a11y-common'
import { CLUSTER, bearer, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// Keyboard, screen-reader and narrow-window checks on the dashboard screens (steps 2, 4, 5, 8, 10, 12 and 13 of the 0.9.0
// keyboard review). The dashboards module must be on; the data is Prometheus vectors, and the call graph is answered here.

const long = (i: number) => `checkout-service-number-${i}-in-the-payments-namespace`
const vec = (label: string, value: string, v: number) => `label_replace(vector(${v}), "${label}", "${value}", "", "")`
const many = Array.from({ length: 20 }, (_, i) => vec('series', `s${i}`, i + 1)).join(' or ')
const names = Array.from({ length: 8 }, (_, i) => vec('service', long(i), 1500 + i)).join(' or ')
const end = (name: string) => ({ id: `n/Deployment/${name}`, namespace: 'n', kind: 'Deployment', name })
const edges = ['api', 'db', 'cache'].map((to, i) => ({ from: end('web'), to: end(to), sources: ['traces'], requests: 100 - i, errors: i === 1 ? 5 : 0, error_ratio: i === 1 ? 0.05 : 0, p90_ms: 40 + i }))

test.describe('dashboard screens by keyboard and at 390 px', () => {
  let skip = ''
  let admin = ''
  let id = ''

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const made = await createDashboard(request, admin, dashboardOf(`e2e-a11y-screens-${stamp()}`, 'E2E a11y screens', {
      time: { from: 'now-1h', to: 'now' },
      panels: {
        big: { kind: 'timeseries', title: 'Twenty series', queries: [prom('A', many)] },
        bars: { kind: 'barchart', title: 'Bars', queries: [prom('A', names, true)], fieldDefaults: { unit: 'eps' }, options: { orientation: 'vertical' } },
        flame: { kind: 'flamegraph', title: 'Flame', queries: [prom('A', vec('stack', 'main;handler;query', 3), true)] },
        graph: { kind: 'nodeGraph', title: 'Calls', options: { namespace: 'n' } },
        hosts: { kind: 'hostmap', title: 'Hosts', queries: [prom('A', vec('instance', 'node-a', 1) + ' or ' + vec('instance', 'node-b', 2), true)] },
        states: { kind: 'state-timeline', title: 'States', queries: [prom('A', 'vector(1)')] },
        heat: { kind: 'heatmap', title: 'Heat', queries: [prom('A', 'vector(1)')] },
        bare: { kind: 'timeseries', title: 'No legend', queries: [prom('A', 'up')], options: { legend: { showLegend: false } } },
        linked: { kind: 'timeseries', title: 'Linked', queries: [prom('A', 'vector(1)')], fieldDefaults: { links: [{ title: 'Runbook', url: 'https://example.com/a' }] } },
      },
      layout: { items: ['big', 'bars', 'flame', 'graph', 'hosts', 'states', 'heat', 'bare', 'linked'].map((panel, i) => ({ panel, x: (i % 2) * 12, y: Math.floor(i / 2) * 8, w: 12, h: 8 })) },
    }), 'e2e a11y screens')
    id = made.id
  })

  test.afterAll(async ({ request }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(async ({ page }) => {
    test.skip(!!skip, skip)
    await page.route('**/resource-graph*', (route) => route.fulfill({ json: { calls: { available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length } } }))
  })

  const view = (extra = '') => `/dashboards/${id}?cluster=${CLUSTER}${extra}`

  test('step 2: eps and the long bar names at 1440 and 390; whether they read well is a person\'s call', async ({ page }, info) => {
    await page.goto(view('&viewPanel=bars'))
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const large = page.getByTestId('dashboard-panel-large')
      const bars = large.getByTestId('barchart-panel')
      await expect(bars).toBeVisible({ timeout: 30_000 })
      await expect(bars).toContainText(/evt\/s/)
      // names drawn straight must not run into each other; tilted names overlap as boxes by design and are only captured
      if ((await large.getByTestId('barchart-tilted').count()) === 0) {
        const boxes = await bars.getByTestId('barchart-group').locator(':scope > span[title], :scope > button[title]').evaluateAll((els) => els.filter((e) => e.textContent!.trim() !== '').map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom })))
        expect(boxes.length, `bar names drawn at ${width}`).toBeGreaterThan(0)
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
          const [a, b] = [boxes[i], boxes[j]]
          expect(a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1, `names ${i} and ${j} overlap at ${width}`).toBe(false)
        }
      }
      await noSideScroll(page, `bars ${width}`)
      await info.attach(`bars-${width}`, { body: await page.screenshot(), contentType: 'image/png' })
    }
  })

  test('step 4: the readout of an enlarged panel stays in the window, and its menu is on top', async ({ page }) => {
    await page.goto(view('&viewPanel=big'))
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const plot = page.getByTestId('timeseries-plot').last()
      await expect(plot).toBeVisible({ timeout: 30_000 })
      await plot.focus()
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
      const readout = page.getByTestId('timeseries-readout')
      await expect(readout).toBeVisible()
      await insideViewport(page, readout, `readout ${width}`)
    }
    // a scroll that moves the button closes its menu: the click comes once the button is in sight and the scroll was told
    await page.getByTestId('panel-menu').last().scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await page.getByTestId('panel-menu').last().click()
    const first = page.getByTestId('panel-menu-list').locator('button, a').first()
    await expect(first).toBeVisible()
    expect(await onTop(first), 'the first item is under another layer').toBe(true)
  })

  test('step 4: in kiosk mode Tab reaches the panel and leaves it, at 200% text too', async ({ page }) => {
    await page.goto(view('&kiosk=1&viewPanel=big'))
    const plot = page.getByTestId('timeseries-plot').last()
    await expect(plot).toBeVisible({ timeout: 30_000 })
    await tabTo(page, '[data-testid="timeseries-plot"]')
    let left = false
    for (let i = 0; i < 60 && !left; i++) {
      await page.keyboard.press('Tab')
      left = await page.evaluate(() => !document.activeElement?.closest('[data-testid="timeseries-plot"]'))
    }
    expect(left, 'the focus is held in the plot').toBe(true)
    await noSideScroll(page, 'kiosk')
    await page.addStyleTag({ content: 'html { font-size: 200% }' })
    await noSideScroll(page, 'kiosk at 200% text')
    await plot.focus()
    await page.keyboard.press('ArrowRight')
    await insideViewport(page, page.getByTestId('timeseries-readout'), 'kiosk readout at 200% text')
  })

  test('step 5: the drawings in four color modes, axe contrast and a capture each', async ({ page }, info) => {
    test.setTimeout(180_000)
    await page.goto(view())
    await expect(page.getByTestId('flame-rect').first()).toBeVisible({ timeout: 30_000 })
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 2400 })
      for (const mode of ['light', 'dark', 'hc', 'default']) {
        // "default" is the absence of a chosen mode
        if (mode === 'default') {
          await page.evaluate(() => localStorage.removeItem('kubeast.colorMode'))
          await page.reload()
        } else await colorMode(page, mode)
        await expect(page.getByTestId('flame-rect').first()).toBeVisible({ timeout: 30_000 })
        for (const testId of ['nodegraph-svg', 'barchart-panel', 'heatmap-cell']) await expect(page.getByTestId(testId).first()).toBeAttached({ timeout: 30_000 })
        const found = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()
        expect(found.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' '))), `contrast outside svg ${mode} ${width}`).toEqual([])
        // axe leaves words drawn in an svg undecided: their two colours are read and reckoned here
        await edgedWords(page, '[data-testid="flame-svg"] text', `${mode} ${width}`)
        await info.attach(`colours-${mode}-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
      }
    }
  })

  test('svg marks show a focus outline after Tab, in four color modes', async ({ page }, info) => {
    await page.goto(view())
    for (const mode of ['light', 'dark', 'hc', 'default']) {
      if (mode === 'default') {
        await page.evaluate(() => localStorage.removeItem('kubeast.colorMode'))
        await page.reload()
      } else await colorMode(page, mode)
      for (const mark of ['flame-rect', 'nodegraph-node']) {
        await expect(page.getByTestId(mark).first()).toBeVisible({ timeout: 30_000 })
        // put the focus just before the drawing's one stop and come to it by Tab, so :focus-visible applies
        await page.locator(`[data-testid="${mark}"][tabindex="0"]`).first().focus()
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Tab')
        const ring = await page.evaluate(() => {
          const s = getComputedStyle(document.activeElement!)
          return { testid: document.activeElement!.getAttribute('data-testid'), style: s.outlineStyle, width: parseFloat(s.outlineWidth) }
        })
        expect(ring.testid, `${mark} ${mode}: Tab returns to the mark`).toBe(mark)
        expect(ring.style, `${mark} ${mode}: outline style`).not.toBe('none')
        expect(ring.width, `${mark} ${mode}: outline width`).toBeGreaterThan(0)
        await info.attach(`focus-${mark}-${mode}`, { body: await page.screenshot(), contentType: 'image/png' })
      }
    }
  })

  test('step 10: the metric list keeps the marked row in view and the button says the value', async ({ page }) => {
    await page.goto(`/dashboards/${id}/edit?cluster=${CLUSTER}`)
    await page.locator('[data-testid="layout-box"][data-panel="bare"]').getByTestId('layout-edit').click()
    await expect(page.getByTestId('panel-editor')).toBeVisible()
    const metric = page.getByTestId('panel-builder-0-form-metric')
    await metric.click()
    const search = page.getByTestId('panel-builder-0-form-metric-search')
    const options = page.getByTestId('panel-builder-0-form-metric-option')
    await expect.poll(() => options.count(), { timeout: 30_000 }).toBeGreaterThan(15)
    for (let i = 0; i < 15; i++) await search.press('ArrowDown')
    const active = (await search.getAttribute('aria-activedescendant'))!
    const row = page.locator(`[id="${active}"]`)
    const shown = await row.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const list = el.closest('[role="listbox"]')!.getBoundingClientRect()
      return r.top >= list.top - 1 && r.bottom <= list.bottom + 1
    })
    expect(shown, 'the marked row is outside the list').toBe(true)
    const name = (await row.innerText()).split('\n')[0].trim()
    await search.press('Enter')
    await expect(metric).toHaveAccessibleName(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    // picked and opened again: the search box is empty and the list is the whole list, not the last search
    await metric.click()
    await expect(search).toHaveValue('')
    await expect.poll(() => options.count()).toBeGreaterThan(15)
  })

  test('step 13: the Service map is one Tab stop and has no nested controls', async ({ page }, info) => {
    await page.goto('/service-map?namespace=n')
    await expect(page.getByTestId('nodegraph-node')).toHaveCount(4)
    await expect(page.getByTestId('nodegraph-svg').locator('[tabindex="0"]')).toHaveCount(1)
    await expect(page.getByTestId('nodegraph-node').locator('a, button, input, [role="button"], [tabindex]')).toHaveCount(0)
    await commonChecks(page, info, 'service-map', async () => { await expect(page.getByTestId('nodegraph-node')).toHaveCount(4) })
  })

  test('the list\'s tabs scroll inside their own row at 390 px, on one line each, and the page does not', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    for (const tab of ['dashboards', 'library', 'playlists', 'trash']) {
      await page.goto(`/dashboards?tab=${tab}`)
      const row = page.getByTestId('dashboards-tabs')
      await expect(row).toBeVisible()
      expect(await row.evaluate((e) => e.scrollWidth > e.clientWidth), `the row scrolls: ${tab}`).toBe(true)
      const heights = await row.getByRole('tab').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))
      expect(Math.max(...heights), `one line a tab: ${tab}`).toBeLessThan(45)
      await noSideScroll(page, `dashboards list ${tab} 390`)
    }
  })

  test('an address naming a tab past the row\'s edge opens with that tab in sight, the page not moved', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/dashboards?tab=trash')
    const row = page.getByTestId('dashboards-tabs')
    await expect.poll(() => row.evaluate((e) => {
      const a = e.querySelector('[aria-selected="true"]')!.getBoundingClientRect(), b = e.getBoundingClientRect()
      return a.left >= b.left - 1 && a.right <= b.right + 1
    })).toBe(true)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })

  test('each auto refresh choice stands on one line', async ({ page }) => {
    await page.goto(view())
    await page.getByTestId('dashboard-refresh-choice').click()
    const options = page.getByRole('option')
    await expect(options.first()).toBeVisible()
    const heights = await options.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))
    expect(Math.max(...heights)).toBeLessThan(45)
  })

  test('menus opened inside the enlarged panel dialog keep the keyboard', async ({ page }) => {
    await page.goto(view('&viewPanel=big'))
    const button = page.getByTestId('panel-menu').last()
    await expect(button).toBeVisible({ timeout: 30_000 })
    await button.focus()
    await page.keyboard.press('Enter')
    const list = page.getByTestId('panel-menu-list')
    await expect.poll(() => list.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Tab')
    const where = await page.evaluate(() => {
      const at = document.activeElement
      if (!at || at === document.body) return 'page body'
      return at.closest('[data-testid="panel-menu-list"]') ? 'menu' : at.closest('[role="dialog"]') ? 'dialog' : 'behind the dialog'
    })
    expect(['menu', 'dialog']).toContain(where)
    // the menu is drawn inside the window, not beside it on the page
    await button.focus()
    await page.keyboard.press('Enter')
    expect(await list.evaluate((el) => !!el.closest('[role="dialog"]')), 'the menu is outside the dialog').toBe(true)
  })

  test('the chat window stays over a panel menu', async ({ page }) => {
    await page.goto(view())
    const toggle = page.getByTestId('floating-chat-toggle')
    await expect(page.getByTestId('panel-menu').first()).toBeVisible({ timeout: 30_000 })
    test.skip((await toggle.count()) === 0, 'no floating chat on this install')
    await toggle.click()
    const chat = page.getByTestId('floating-chat-panel')
    await expect(chat).toBeVisible()
    // the second panel is in the right column, under the chat; opened by keyboard, as a pointer would hit the chat
    await page.locator('[data-testid="dashboard-panel"][data-panel="bars"]').getByTestId('panel-menu').focus()
    await page.keyboard.press('Enter')
    const items = page.getByTestId('panel-menu-list').getByRole('menuitem')
    await expect(items.first()).toBeVisible()
    const over = (await chat.boundingBox())!
    // the menu starts above the chat and runs into it: take the rows that lie inside the chat's box
    const under = await items.evaluateAll((els, c) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })
      .filter(([x, y]) => x > c.x && x < c.x + c.width && y > c.y && y < c.y + c.height), over)
    expect(under.length, 'the menu does not reach where the chat is').toBeGreaterThan(0)
    // the menu layer is under the chat's: what is drawn at those rows is the chat
    expect(await page.evaluate((points) => points.map(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="floating-chat-panel"]')), under)).toEqual(under.map(() => true))
  })

  test('step 8: in a resource drawer the related panel menus are over the drawer', async ({ page, request }) => {
    const res = await request.get(`/api/v1/cluster/nodes?cluster=${CLUSTER}`, { headers: bearer(admin) })
    expect(res.ok(), `nodes: ${res.status()}`).toBeTruthy()
    const body = await res.json()
    const node: string = (Array.isArray(body) ? body : body.items)[0].name
    await page.goto(`/?cluster=${CLUSTER}&detail=${encodeURIComponent(`Node/${node}`)}`)
    await page.getByRole('button', { name: 'Related panels', exact: true }).click()
    const related = page.getByTestId('related-panel').first()
    await expect(related).toBeVisible({ timeout: 30_000 })
    await related.getByTestId('panel-menu').click()
    const first = page.getByTestId('panel-menu-list').locator('button, a').first()
    await expect(first).toBeVisible()
    expect(await onTop(first), 'the panel menu is under the drawer').toBe(true)
  })

  // A drawer's panels list nothing for a value (no dashboard around them), so the value menus are looked at in the
  // window of an enlarged panel: it offers no filters there, so its series has a data link to list.
  test('step 8: the value menus of an enlarged panel are over its window and give the keyboard back', async ({ page }) => {
    await page.goto(view('&viewPanel=linked'))
    const large = page.getByTestId('dashboard-panel-large')
    const plot = large.getByTestId('timeseries-plot')
    await expect(plot).toBeVisible({ timeout: 30_000 })
    const inMenu = (list: Locator) => expect.poll(() => list.evaluate((el) => el.contains(document.activeElement)), { message: 'the focus is in the menu' }).toBe(true)

    // the legend's menu, by keyboard
    const button = large.getByTestId('timeseries-row-menu').first()
    await button.focus()
    await page.keyboard.press('Enter')
    const row = page.getByRole('menu', { name: 'Value actions', exact: true })
    await expect(row).toBeVisible()
    await inMenu(row)
    expect(await onTop(row.getByRole('menuitem').first()), 'the legend menu is under the window').toBe(true)
    await page.keyboard.press('Escape')
    await expect(row).toBeHidden()
    await expect(button).toBeFocused()

    // the menu of a point, opened by a click
    // the hint says the pointer is over a point with something to list
    await plot.hover()
    await expect(large.getByTestId('timeseries-point-hint')).toBeVisible()
    await plot.click()
    const value = page.getByTestId('timeseries-point-menu')
    await expect(value).toBeVisible()
    await expect(value).toHaveAccessibleName('Value actions')
    await inMenu(value)
    expect(await onTop(value.getByRole('menuitem').first()), 'the value menu is under the window').toBe(true)
    await page.keyboard.press('Escape')
    await expect(value).toBeHidden()
    await expect(plot).toBeFocused()
    await expect(large, 'Escape closed the window with the menu').toBeVisible()
  })
})

// Step 12 needs a log store: the seed's lines, the same way dashboard-panels.spec.ts reads them.
test.describe('logs panel lines by keyboard', () => {
  let skip = ''
  let admin = ''
  const made: string[] = []

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = !process.env.E2E_CLICKPATH_IDS ? 'runs over the seed: set E2E_CLICKPATH_IDS' : await moduleOff(request, admin)
  })
  test.beforeEach(() => test.skip(!!skip, skip))
  test.afterAll(async ({ request }) => {
    for (const id of made) await removeDashboard(request, admin, id)
  })

  for (const mode of ['drawer', 'inline']) {
    test(`step 12: Enter on the third line's button opens the third line (details ${mode})`, async ({ page, request }) => {
      const d = await createDashboard(request, admin, dashboardOf(`e2e-a11y-logs-${mode}-${stamp()}`, 'E2E a11y logs', {
        time: { from: 'now-6h', to: 'now' },
        panels: { logs: { kind: 'logs', title: 'Lines', queries: [{ refId: 'A', store: 'loki', expr: '{service_name=~"ds-seed.*"}' }], options: mode === 'inline' ? { detailsMode: 'inline' } : {} } },
        layout: { items: [{ panel: 'logs', x: 0, y: 0, w: 24, h: 16 }] },
      }), 'e2e a11y logs')
      made.push(d.id)
      await page.goto(`/dashboards/${d.id}?cluster=${CLUSTER}`)
      const buttons = page.getByTestId('logs-panel-open')
      await expect.poll(() => buttons.count(), { timeout: 30_000 }).toBeGreaterThan(2)
      await page.getByTestId('logs-panel').locator('ol').focus()
      await page.keyboard.press('j')
      await buttons.nth(2).focus()
      await page.keyboard.press('Enter')
      await expect(buttons.nth(2)).toHaveAttribute('aria-expanded', 'true')
      await expect(buttons.nth(0)).toHaveAttribute('aria-expanded', 'false')
      if (mode !== 'inline') return
      const close = page.getByTestId('logs-drawer-close')
      await close.focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('logs-drawer')).toHaveCount(0)
    })
  }
})
