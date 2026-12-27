import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// What the keyboard and a screen reader need of a dashboard, where only a real browser can tell: the panel menu and the menus
// over a window, the tabs, the heatmap without a pointer, a refused read, a narrow screen and a screen without a hover.
// Read only; the dashboard it makes is its own and is removed at the end.

test.describe('dashboards · keyboard', () => {
  let admin = ''
  let skip = ''
  let id = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    // short names and values so that the three stand on one row at 390 px; the long option makes each list wide
    const variables = ['one', 'two', 'three'].map((n) => ({ name: n, label: n, kind: 'custom', options: [{ text: n, value: n }, { text: `${n}-an-option-long-enough-to-make-the-list-as-wide-as-it-gets`, value: 'long' }], current: { text: n, value: n } }))
    const made = await createDashboard(request, admin, dashboardOf(`e2e-keys-${tag}`, `E2E keys ${tag}`, {
      time: { from: 'now-1h', to: 'now' },
      variables,
      panels: {
        bare: { kind: 'timeseries', title: '', queries: [prom('A', 'vector(1)')] },
        // labelled series: a cell of a series without labels has nothing to offer and opens no menu
        heat: { kind: 'heatmap', title: 'Heat', queries: [prom('A', 'topk(3, kube_pod_info)')] },
        first: { kind: 'timeseries', title: 'First tab', queries: [prom('A', 'vector(1)')] },
        second: { kind: 'timeseries', title: 'Second tab', queries: [prom('A', 'vector(2)')] },
      },
      layout: {
        items: [{ panel: 'bare', x: 0, y: 0, w: 12, h: 8 }, { panel: 'heat', x: 12, y: 0, w: 12, h: 8 }],
        rows: [
          { title: 'Alpha', y: 8, tab: true, items: [{ panel: 'first', x: 0, y: 0, w: 24, h: 6 }] },
          { title: 'Beta', y: 9, tab: true, items: [{ panel: 'second', x: 0, y: 0, w: 24, h: 6 }] },
        ],
      },
    }), 'e2e keyboard')
    id = made.id
  })

  test.afterAll(async ({ request }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const view = async (page: Page) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 20_000 })
  }
  const bare = (page: Page) => page.locator('[data-testid="dashboard-panel"][data-panel="bare"]')
  const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '')
  // the element at the middle of the box is the menu's own: nothing lies over it
  const onTop = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  })

  test('step 7 · the panel menu opens into its first item, moves with the arrows and Esc returns to the button', async ({ page }) => {
    await view(page)
    const button = bare(page).getByTestId('panel-menu')
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('panel-menu-list')).toBeVisible()
    const first = await focused(page)
    expect(first).toContain('panel-menu-')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    expect(await focused(page)).not.toBe(first)
    await page.keyboard.press('Home')
    expect(await focused(page)).toBe(first)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('panel-menu-list')).toHaveCount(0)
    await expect(button).toBeFocused()
  })

  test('steps 4 and 9 · a menu opened in the enlarged panel and in the editor preview lies over the window', async ({ page }) => {
    await view(page)
    await bare(page).getByTestId('panel-menu').click()
    await page.getByTestId('panel-menu-enlarge').click()
    await page.getByRole('dialog').getByTestId('panel-menu').click()
    expect(await onTop(page, 'panel-menu-list')).toBe(true)
    await page.keyboard.press('Escape')
    await page.goto(`/dashboards/${id}/edit?cluster=${CLUSTER}`)
    await page.locator('[data-testid="layout-box"][data-panel="bare"]').getByTestId('layout-edit').click()
    await page.getByTestId('panel-preview').getByTestId('panel-menu').click()
    expect(await onTop(page, 'panel-menu-list')).toBe(true)
  })

  test('step 14 · ArrowRight reaches the next tab and Enter opens it, and a heatmap cell is reached and its area chosen without a pointer', async ({ page }) => {
    await view(page)
    const tabs = page.getByTestId('dashboard-tab')
    await tabs.first().focus()
    await page.keyboard.press('ArrowRight')
    await expect(tabs.nth(1)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    const area = page.getByTestId('heatmap-area')
    await area.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(page.getByTestId('heatmap-cursor')).toBeVisible()
    await expect(page.getByTestId('heatmap-said')).not.toHaveText('')
    await page.keyboard.press('Shift+ArrowLeft')
    await expect(page.getByTestId('heatmap-selection')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('heatmap-cell-menu')).toBeVisible()
  })

  test('step 15 · the countdown of a refused read is outside the alert', async ({ page }) => {
    await page.route(/\/prometheus\/query(_range)?\?/, (route) => route.fulfill({ status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' }, body: JSON.stringify({ detail: 'too many reads' }) }))
    // the page's own timers are driven here, so the three seconds pass without a fixed wait
    await page.clock.install()
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    const alert = page.getByTestId('dashboard-read-issue').getByRole('alert')
    // the page waits the 30 s Retry-After out and asks once more before it says so
    await expect(async () => {
      await page.clock.runFor(5_000)
      await expect(alert).toBeVisible({ timeout: 500 })
    }).toPass({ timeout: 20_000 })
    const said = await alert.innerText()
    await page.clock.runFor(3_000)
    expect(await alert.innerText()).toBe(said)
  })

  test.describe('390px', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('step 17 · each variable list stays on the screen', async ({ page }) => {
      await view(page)
      // no panel uses them, so the bar folds them behind one button
      await page.getByTestId('dashboard-variables-unused').click()
      for (const name of ['one', 'two', 'three']) {
        const button = page.getByTestId(`dashboard-variable-${name}`)
        await button.click()
        const popup = page.locator(`[id="${await button.getAttribute('aria-controls')}"]`)
        const box = (await popup.boundingBox())!
        // the check means something only where a list opened at its button's left edge would leave the screen
        if (name !== 'one') expect((await button.boundingBox())!.x + box.width, `${name}: the list would fit anyway`).toBeGreaterThan(390)
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(390)
        await page.keyboard.press('Escape')
      }
    })
  })

  test.describe('touch', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    test('step 4 · without a hover the ⋯ of an untitled panel is drawn', async ({ page }) => {
      await view(page)
      const header = bare(page).locator('header')
      await expect(header).toHaveAttribute('data-headless', 'true')
      expect(await header.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1)
    })
  })
})
