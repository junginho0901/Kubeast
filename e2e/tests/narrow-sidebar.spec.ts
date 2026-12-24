import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The sidebar's three shapes (frontend/src/components/SidebarShell.tsx): at 420, 700 and 1280 px, and at 767 and 768, the
// page's width, the menu as a window over the page (button, close button, Escape, the dim layer, a link, the focus inside
// and back on the button, Tab kept inside by counting the stops), what stays when the window crosses 768 px, the
// address changing under an open menu, the chat shortcut, the nested Escape of the cluster list, a short screen not
// scrolling by the bar, and axe-core on the closed page and on the open menu in each of the four colour modes (the
// enhanced contrast rule, 7:1, in the high contrast one). WCAG 2.2 SC 1.4.10 Reflow, 2.4.11 Focus Not Obscured,
// W3C APG Dialog (Modal).

const MODES = ['default', 'dark', 'light', 'hc'] as const
const HEIGHT = 900

async function open(page: Page, width: number, mode = 'default', path = '/account', cluster = 'self') {
  await page.setViewportSize({ width, height: HEIGHT })
  await page.goto(`${path}?cluster=${cluster}`)
  await page.evaluate((m) => localStorage.setItem('kubeast.colorMode', m), mode)
  await page.goto(`${path}?cluster=${cluster}`)
  await expect(page.locator('main h1').first()).toBeVisible()
}

async function violations(page: Page, mode: string) {
  const rules = [mode === 'hc' ? 'color-contrast-enhanced' : 'color-contrast', 'aria-valid-attr-value', 'aria-dialog-name', 'button-name']
  const result = await new AxeBuilder({ page }).withRules(rules).analyze()
  return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}`))
}

const insideMenu = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('#app-sidebar'))

// numbers the Tab stops of the open menu in their order (the same ones the app's keepTabIn walks) and returns how many
async function numberStops(page: Page): Promise<number> {
  return page.evaluate(() => {
    const root = document.querySelector('#app-sidebar')!
    const stops = [...root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest('[inert]'))
    stops.forEach((el, i) => el.setAttribute('data-stop', String(i)))
    return stops.length
  })
}

const stopNow = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-stop') ?? 'outside')

test.describe('the sidebar under 768 px', () => {
  for (const width of [420, 700]) {
    test(`at ${width} px the page has the whole width and the menu is behind a button`, async ({ page }) => {
      await open(page, width)
      const box = await page.locator('main').boundingBox()
      expect(box?.x).toBeLessThanOrEqual(1)
      expect(box?.width).toBeGreaterThanOrEqual(width - 2)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1)
      const button = page.getByTestId('sidebar-open')
      await expect(button).toBeVisible()
      await expect(button).toHaveAttribute('aria-expanded', 'false')
      await expect(button).toHaveAttribute('aria-controls', 'app-sidebar')
      await expect(page.locator('#app-sidebar')).toBeHidden()
    })
  }

  test('at 1280 px the sidebar is the fixed bar and there is no button', async ({ page }) => {
    await open(page, 1280)
    await expect(page.getByTestId('sidebar-open')).toHaveCount(0)
    await expect(page.locator('#app-sidebar')).toBeVisible()
    const box = await page.locator('main').boundingBox()
    expect(Math.round(box?.x ?? 0)).toBe(256)
  })

  test('the width of 767 px is narrow, 768 px is the icon rail and 1280 px the full bar', async ({ page }) => {
    await open(page, 767)
    await expect(page.getByTestId('sidebar-open')).toHaveCount(1)
    const left = async () => Math.round((await page.locator('main').boundingBox())?.x ?? -1)
    expect(await left()).toBe(0)
    await page.setViewportSize({ width: 768, height: HEIGHT })
    await expect(page.getByTestId('sidebar-open')).toHaveCount(0)
    await expect.poll(left).toBe(50)
    await page.setViewportSize({ width: 1280, height: HEIGHT })
    await expect.poll(left).toBe(256)
  })

  test('a person folds the bar, it stays folded on the next load, and a group opens beside it by the keyboard', async ({ page }) => {
    await open(page, 1440)
    await page.getByTestId('sidebar-collapse').click()
    const left = async () => Math.round((await page.locator('main').boundingBox())?.x ?? -1)
    await expect.poll(left).toBe(50)
    await page.reload()
    await expect(page.locator('main h1').first()).toBeVisible()
    expect(await left()).toBe(50)
    const group = page.locator('#app-sidebar [data-group="workloads"]')
    await group.focus()
    await page.keyboard.press('ArrowRight')
    const flyout = page.getByTestId('sidebar-flyout')
    await expect(flyout.locator('a[href]').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(flyout).toHaveCount(0)
    await expect(group).toBeFocused()
    await page.getByTestId('sidebar-collapse').click()
    await expect.poll(left).toBe(256)
  })

  test('the menu opens over the page, keeps Tab inside by the stop count, and Escape gives the focus back to the button', async ({ page }) => {
    await open(page, 700)
    const button = page.getByTestId('sidebar-open')
    await button.click()
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('#app-sidebar')).toHaveAttribute('role', 'dialog')
    expect(await insideMenu(page)).toBe(true)
    const stops = await numberStops(page)
    expect(stops).toBeGreaterThan(2)
    const first = await stopNow(page)
    expect(first).toBe('0')
    // Tab through every stop: each one is a stop of the menu, and one more press comes round to the first
    for (let i = 1; i < stops; i++) {
      await page.keyboard.press('Tab')
      expect(await stopNow(page)).toBe(String(i))
    }
    await page.keyboard.press('Tab')
    expect(await stopNow(page)).toBe('0')
    await page.keyboard.press('Tab')
    expect(await stopNow(page)).toBe('1')
    // Shift+Tab from the first goes to the last
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Shift+Tab')
    expect(await stopNow(page)).toBe(String(stops - 1))
    await page.keyboard.press('Escape')
    await expect(page.locator('#app-sidebar')).toBeHidden()
    await expect(button).toHaveAttribute('aria-expanded', 'false')
    await expect(button).toBeFocused()
  })

  test('the close button closes the menu and gives the focus back to the button', async ({ page }) => {
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    const close = page.getByTestId('sidebar-close')
    await expect(close).toHaveAttribute('aria-label', /^(Close menu|메뉴 닫기)$/)
    await close.click()
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('sidebar-scrim')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-open')).toBeFocused()
  })

  test('a press on the dim layer closes the menu', async ({ page }) => {
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    await expect(page.getByTestId('sidebar-scrim')).toBeVisible()
    await page.mouse.click(680, 400)
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('sidebar-scrim')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-open')).toBeFocused()
  })

  test('a link in the menu goes to its page and closes the menu', async ({ page }) => {
    await open(page, 420)
    await page.getByTestId('sidebar-open').click()
    const link = page.locator('#app-sidebar nav a[href]:visible').first()
    const href = await link.getAttribute('href')
    await link.click()
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'false')
    expect(new URL(page.url()).pathname).toBe(href?.split('?')[0])
  })

  test('going back in the history closes an open menu', async ({ page }) => {
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    const link = page.locator('#app-sidebar nav a[href]:visible').first()
    const href = (await link.getAttribute('href'))?.split('?')[0]
    await link.click()
    expect(new URL(page.url()).pathname).toBe(href)
    await page.getByTestId('sidebar-open').click()
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'true')
    await page.goBack()
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('sidebar-scrim')).toHaveCount(0)
  })

  test('the chat shortcut does not open the chat under the dim layer', async ({ page }) => {
    const panel = page.getByTestId('floating-chat-panel')
    await open(page, 700)
    // the key follows the page's own platform rule (useChatShortcut isMacPlatform), not the host: the Desktop Chrome device says Windows
    const mac = await page.evaluate(() => {
      const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
      return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || '')
    })
    const shortcut = mac ? 'Meta+Slash' : 'Control+Slash'
    test.skip(await page.getByTestId('floating-chat-toggle').count() === 0, 'the AI chat is off on this cluster, so there is no shortcut to press')
    // the same key with the menu closed does open the chat: this is how long it takes to be drawn
    const started = Date.now()
    await page.keyboard.press(shortcut)
    await expect(panel).toBeVisible()
    const took = Date.now() - started
    // a fresh page, the menu open, the same key: no panel is drawn over twice that time
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press(shortcut)
    const hold = Math.max(1500, took * 2)
    await expect.poll(async () => {
      const until = Date.now() + hold
      let most = 0
      while (Date.now() < until) most = Math.max(most, await panel.count())
      return most
    }, { timeout: hold + 10_000 }).toBe(0)
    // the focus is in the menu, which is outside the inert layers, and the chat's button is only covered
    expect(await insideMenu(page)).toBe(true)
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('floating-chat-toggle')).toHaveCount(1)
  })

  test('Escape on an open cluster list closes the list and leaves the menu open', async ({ page }) => {
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    const picker = page.getByTestId('cluster-picker')
    test.skip(await picker.isDisabled(), 'one cluster only: the picker has no list to open')
    await picker.click()
    await expect(page.locator('[data-testid^="cluster-option-"]').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-testid^="cluster-option-"]')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'false')
  })

  test('a cluster picked in the menu closes the menu', async ({ page }) => {
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    const picker = page.getByTestId('cluster-picker')
    test.skip(await picker.isDisabled(), 'one cluster only: nothing to pick')
    await picker.click()
    await page.locator('[data-testid^="cluster-option-"]').first().click()
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('sidebar-scrim')).toHaveCount(0)
  })

  test('widening the window to 1280 px lets the menu window go', async ({ page }) => {
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    await expect(page.getByTestId('sidebar-scrim')).toBeVisible()
    await page.setViewportSize({ width: 1280, height: HEIGHT })
    await expect(page.getByTestId('sidebar-scrim')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-open')).toHaveCount(0)
    await expect(page.locator('#app-sidebar')).toBeVisible()
    await page.setViewportSize({ width: 700, height: HEIGHT })
    await expect(page.getByTestId('sidebar-open')).toHaveAttribute('aria-expanded', 'false')
  })

  test('the page keeps its drawn parts when the window crosses 768 px both ways', async ({ page }) => {
    await open(page, 1100)
    // a mark on the page's own element: it stays only while the element is not drawn again
    await page.locator('main').evaluate((el) => el.setAttribute('data-kept', 'yes'))
    await page.setViewportSize({ width: 700, height: HEIGHT })
    await expect(page.getByTestId('sidebar-open')).toHaveCount(1)
    await expect(page.locator('main')).toHaveAttribute('data-kept', 'yes')
    await page.setViewportSize({ width: 1100, height: HEIGHT })
    await expect(page.getByTestId('sidebar-open')).toHaveCount(0)
    await expect(page.locator('main')).toHaveAttribute('data-kept', 'yes')
  })

  test('the floating chat button is under the dim layer while the menu is open', async ({ page }) => {
    await open(page, 700)
    await page.getByTestId('sidebar-open').click()
    const toggle = page.getByTestId('floating-chat-toggle')
    test.skip(await toggle.count() === 0, 'the AI chat is off on this cluster, so there is no floating button to cover')
    const hit = await toggle.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.getAttribute('data-testid')
    })
    expect(hit).toBe('sidebar-scrim')
  })

  test('a short screen does not scroll by the bar at 700 px', async ({ page }) => {
    await open(page, 700, 'default', '/monitoring')
    await page.waitForTimeout(500)
    const over = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)
    expect(over).toBeLessThanOrEqual(1)
  })

  test('a link to a card on the page is not hidden under the bar', async ({ page }) => {
    await open(page, 700)
    const card = page.locator('#node-shell')
    test.skip(await card.count() === 0, 'node shell is off on this install, so the account page has no such card')
    await page.goto('/account?cluster=self#node-shell')
    await expect(card).toBeVisible()
    await page.waitForTimeout(500)
    const [top, barBottom] = await page.evaluate(() => [
      document.querySelector('#node-shell')!.getBoundingClientRect().top,
      document.querySelector('[data-testid="narrow-bar"]')!.getBoundingClientRect().bottom,
    ])
    expect(top).toBeGreaterThanOrEqual(barBottom - 1)
  })

  test('a kiosk at 700 px has neither the bar nor the button', async ({ page, request }) => {
    const admin = await login(request)
    const off = await moduleOff(request, admin)
    test.skip(!!off, off)
    // the test makes its own dashboard and removes it, so it needs no one else's
    const spec = {
      time: { from: 'now-1h', to: 'now' },
      panels: { ts: { kind: 'timeseries', title: 'Up', queries: [prom('A', 'up')] } },
      layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 24, h: 8 }] },
    }
    const tag = stamp()
    const made = await createDashboard(request, admin, dashboardOf(`e2e-kiosk-${tag}`, `E2E kiosk ${tag}`, spec), 'e2e kiosk')
    try {
      await open(page, 700, 'default', '/dashboards', CLUSTER)
      const link = page.locator(`a[href^="/dashboards/${made.id}"]`).first()
      await expect(link).toBeVisible({ timeout: 20_000 })
      const href = (await link.getAttribute('href'))!.split('?')[0]
      await page.goto(`${href}?kiosk=1&cluster=${CLUSTER}`)
      // the dashboard is drawn before the absence is read, so an empty page does not pass for a kiosk
      await expect(page.getByTestId('dashboard-panel').first()).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('sidebar-open')).toHaveCount(0)
      await expect(page.locator('#app-sidebar')).toHaveCount(0)
      expect(Math.round((await page.locator('main').boundingBox())?.x ?? -1)).toBe(0)
    } finally {
      await removeDashboard(request, admin, made.id)
    }
  })

  for (const mode of MODES) {
    test(`axe on the closed page and the open menu at 420 px in ${mode}`, async ({ page }) => {
      await open(page, 420, mode)
      expect(await page.evaluate(() => document.documentElement.dataset.colorMode ?? 'default')).toBe(mode)
      expect(await violations(page, mode)).toEqual([])
      await page.getByTestId('sidebar-open').click()
      await expect(page.locator('#app-sidebar')).toBeVisible()
      expect(await violations(page, mode)).toEqual([])
    })
  }
})
