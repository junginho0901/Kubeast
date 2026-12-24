import { test, expect, type Page } from '@playwright/test'

// Colour modes (DESIGN.md "Colour modes"): the Account page's Color mode puts default (deep navy), dark (grey) or
// light (off-white) on <html data-color-mode>, keeps the choice in localStorage under kubeast.colorMode and sets it
// again before the first paint after a reload. Text on a surface (ink) follows the mode; white text on the sky stays
// white; the sign-in page takes the chosen mode's ground. The point colour (Carrot, Broccoli) is a second choice that only
// Light and Dark take; it is stored with the brightness as one value and colours the icon and the tab icon too.
import { GROUND, lowContrast, MODES } from './contrast'

const KEY = 'kubeast.colorMode'
const PAGE_BG = { default: 'rgb(13, 17, 25)', dark: 'rgb(20, 20, 20)', light: 'rgb(245, 247, 248)', hc: 'rgb(0, 0, 0)' }

const htmlMode = (page: Page) => page.evaluate(() => document.documentElement.dataset.colorMode ?? null)
const htmlBg = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)
const stored = (page: Page) => page.evaluate((k) => localStorage.getItem(k), KEY)
const htmlAccent = (page: Page) => page.evaluate(() => document.documentElement.dataset.accent ?? null)
// --acc-icon of each point colour (frontend/src/ui-theme.css)
// a built stylesheet may write #ff6600 as #f60
const ICON_FILL = { carrot: /fill="#(ff6600|f60)"/, green: /fill="#00c362"/ }
const ACCENT_MODES = [
  { mode: 'carrot', brightness: 'light', point: 'carrot' },
  { mode: 'carrot-dark', brightness: 'dark', point: 'carrot' },
  { mode: 'green', brightness: 'light', point: 'green' },
  { mode: 'green-dark', brightness: 'dark', point: 'green' },
] as const
const logoSrc = async (page: Page) => decodeURIComponent((await page.getByTestId('brand-logo').first().getAttribute('src')) ?? '')
const tabIcons = (page: Page) => page.evaluate(() => [...document.querySelectorAll('link[rel="icon"]')].map((l) => decodeURIComponent(l.getAttribute('href') ?? '')))
// the buttons fade their colours (transition-colors): poll until they settle
const colorOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).color)

test.describe('Color mode', () => {
  test('Settings switches the mode, a reload keeps it, Default puts the navy back', async ({ page }) => {
    await page.goto('/account')
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
    await page.reload()
    expect(await htmlMode(page)).toBeNull()
    await expect.poll(() => htmlBg(page)).toBe(PAGE_BG.default)
    await expect(page.getByTestId('color-mode-default')).toHaveAttribute('aria-checked', 'true')

    await page.getByTestId('color-mode-dark').click()
    expect(await htmlMode(page)).toBe('dark')
    expect(await stored(page)).toBe('dark')
    await expect.poll(() => htmlBg(page)).toBe(PAGE_BG.dark)

    await page.getByTestId('color-mode-light').click()
    expect(await stored(page)).toBe('light')
    await page.reload()
    // set by public/color-mode.js before the app runs, and the control shows it
    expect(await htmlMode(page)).toBe('light')
    await expect.poll(() => htmlBg(page)).toBe(PAGE_BG.light)
    await expect(page.getByTestId('color-mode-light')).toHaveAttribute('aria-checked', 'true')

    await page.getByTestId('color-mode-default').click()
    expect(await htmlMode(page)).toBeNull()
    // Default is a choice too (stored), so a system asking for more contrast does not override it
    expect(await stored(page)).toBe('default')
    await expect.poll(() => htmlBg(page)).toBe(PAGE_BG.default)

    await page.getByTestId('color-mode-hc').click()
    expect(await htmlMode(page)).toBe('hc')
    expect(await stored(page)).toBe('hc')
    await expect.poll(() => htmlBg(page)).toBe(PAGE_BG.hc)
  })

  test('text on a surface follows the mode, white on the sky stays white', async ({ page }) => {
    await page.goto('/account')
    await page.getByTestId('color-mode-light').click()
    // the page title is ink: near-black on the off-white page
    await expect.poll(() => colorOf(page, 'main h1')).toBe('rgb(31, 35, 40)')
    // the selected segment is a raised surface, so its text is ink too
    await expect.poll(() => colorOf(page, '[data-testid="color-mode-light"]')).toBe('rgb(31, 35, 40)')
    // text on the sky fill (the one filled button of a screen) stays white
    await page.goto('/cluster/namespaces')
    await expect.poll(() => colorOf(page, 'main .page-head .btn-primary:not(.seed-secondary)')).toBe('rgb(255, 255, 255)')
    await page.goto('/account')
    await page.getByTestId('color-mode-dark').click()
    await expect.poll(() => colorOf(page, 'main h1')).toBe('rgb(255, 255, 255)')
    await page.getByTestId('color-mode-default').click()
    await expect.poll(() => colorOf(page, 'main h1')).toBe('rgb(255, 255, 255)')
  })

  test("the sign-in page takes the chosen mode's ground", async ({ browser }) => {
    for (const mode of ['default', 'dark', 'light', 'hc'] as const) {
      const ctx = await browser.newContext()
      await ctx.addInitScript(([k, m]) => localStorage.setItem(k, m), [KEY, mode])
      const page = await ctx.newPage()
      await page.goto('/login')
      await expect(page.locator('input[autocomplete="email"]').first()).toBeVisible()
      expect(await htmlMode(page)).toBe(mode === 'default' ? null : mode)
      await expect.poll(() => page.locator('.seed-auth').evaluate((el) => getComputedStyle(el).backgroundColor), mode).toBe(PAGE_BG[mode])
      await ctx.close()
    }
  })

  for (const { mode, brightness, point } of ACCENT_MODES) {
    test(`${mode}: picked as brightness and point colour, kept by a reload, on the icon and the tab icon`, async ({ page }) => {
      await page.goto('/account')
      await page.evaluate((k) => localStorage.removeItem(k), KEY)
      await page.reload()
      await page.getByTestId(`color-mode-${brightness}`).click()
      await page.getByTestId(`color-point-${point}`).click()
      const applied = async () => {
        expect(await stored(page)).toBe(mode)
        expect(await htmlMode(page)).toBe(brightness)
        expect(await htmlAccent(page)).toBe(point)
        await expect(page.getByTestId(`color-mode-${brightness}`)).toHaveAttribute('aria-checked', 'true')
        await expect(page.getByTestId(`color-point-${point}`)).toHaveAttribute('aria-checked', 'true')
        await expect.poll(() => logoSrc(page)).toMatch(ICON_FILL[point])
        await expect.poll(async () => {
          const icons = await tabIcons(page)
          return icons.length > 0 && icons.every((href) => ICON_FILL[point].test(href))
        }, 'every tab icon link').toBe(true)
      }
      await applied()
      await page.reload()
      await applied()
      await page.evaluate((k) => localStorage.removeItem(k), KEY)
    })
  }

  test('Default and High contrast keep blue: no point colour to pick, the product icon as shipped', async ({ page }) => {
    await page.goto('/account')
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
    await page.reload()
    for (const fixed of ['default', 'hc'] as const) {
      await page.getByTestId('color-mode-light').click()
      await page.getByTestId('color-point-carrot').click()
      expect(await htmlAccent(page)).toBe('carrot')
      await page.getByTestId(`color-mode-${fixed}`).click()
      expect(await stored(page)).toBe(fixed)
      expect(await htmlAccent(page)).toBeNull()
      for (const point of ['blue', 'carrot', 'green']) await expect(page.getByTestId(`color-point-${point}`)).toBeDisabled()
      await expect(page.getByTestId('color-point-blue')).toHaveAttribute('aria-checked', 'true')
      await expect(page.getByTestId('color-point-fixed')).toBeVisible()
      await expect.poll(() => logoSrc(page)).toBe('/icon.svg')
      await expect.poll(() => tabIcons(page)).toEqual(['/favicon.ico', '/icon.svg'])
    }
    await page.evaluate((k) => localStorage.removeItem(k), KEY)
  })

  test('with nothing chosen the system asking for more contrast gives High contrast, a choice still wins', async ({ browser }) => {
    const ctx = await browser.newContext({ contrast: 'more' })
    const page = await ctx.newPage()
    await page.goto('/login')
    await expect(page.locator('input[autocomplete="email"]').first()).toBeVisible()
    expect(await htmlMode(page)).toBe('hc')
    await page.evaluate((k) => localStorage.setItem(k, 'default'), KEY)
    await page.reload()
    await expect(page.locator('input[autocomplete="email"]').first()).toBeVisible()
    expect(await htmlMode(page)).toBeNull()
    await ctx.close()
  })

  test('the app sets the stored mode when public/color-mode.js did not run', async ({ browser }) => {
    const ctx = await browser.newContext()
    await ctx.addInitScript(([k, m]) => localStorage.setItem(k, m), [KEY, 'dark'])
    let blocked = 0
    await ctx.route('**/color-mode.js', (route) => {
      blocked++
      return route.abort()
    })
    const page = await ctx.newPage()
    await page.goto('/login')
    await expect(page.locator('input[autocomplete="email"]').first()).toBeVisible()
    expect(blocked).toBeGreaterThan(0)
    await expect.poll(() => htmlMode(page)).toBe('dark')
    await expect.poll(() => htmlBg(page)).toBe(PAGE_BG.dark)
    await ctx.close()
  })
})

// The pages outside the sidebar, which screen-consistency.spec.ts does not open. Each is reached by changing the
// browser's answers only; nothing is written to the server.
const OUTSIDE = [
  {
    name: 'sign-in',
    signedOut: true,
    path: '/login',
    ready: (page: Page) => page.locator('.seed-auth input[type="password"]'),
  },
  {
    name: 'sign-up',
    signedOut: true,
    path: '/login',
    // the console's reads carry ?cluster=, so the patterns end with *
    arrange: (page: Page) => page.route('**/api/v1/auth/oidc/config*', (route) =>
      route.fulfill({ json: { enabled: false, display_name: '', password_login: 'on', registration: true } })),
    open: (page: Page) => page.locator('.seed-auth .link-button').first().click(),
    ready: (page: Page) => page.locator('.seed-auth input[autocomplete="name"]'),
  },
  {
    name: 'waiting for approval',
    path: '/',
    arrange: (page: Page) => page.route('**/api/v1/auth/me*', async (route) => {
      const response = await route.fetch()
      const me = await response.json()
      await route.fulfill({ response, json: { ...me, role: { ...me.role, name: 'Pending' } } })
    }),
    ready: (page: Page) => page.locator('.seed-auth h1'),
  },
  {
    name: 'first setup',
    path: '/setup',
    // as on a first start inside a cluster, where "Use this cluster" is open and chosen from the first paint
    arrange: async (page: Page) => {
      await page.route('**/api/v1/auth/setup/status*', (route) => route.fulfill({ json: { configured: false } }))
      await page.route('**/api/v1/system/deployment-mode*', (route) => route.fulfill({ json: { mode: 'k8s' } }))
    },
    ready: (page: Page) => page.locator('.seed-auth h1'),
  },
]

for (const screen of OUTSIDE) {
  test(`the ${screen.name} page's text is readable in every mode`, async ({ page }) => {
    if (screen.signedOut) await page.context().clearCookies()
    await screen.arrange?.(page)
    await page.goto(screen.path)
    const low: string[] = []
    for (const mode of MODES) {
      await page.evaluate(([k, m]) => localStorage.setItem(k, m), [KEY, mode])
      await page.reload()
      await screen.open?.(page)
      await expect(screen.ready(page)).toBeVisible()
      expect(await htmlMode(page) ?? 'default').toBe(GROUND[mode] ?? mode)
      // the pages fade their parts in: read the colours once they have arrived
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)))
      low.push(...await lowContrast(page, `${screen.name} in ${mode}`, undefined, undefined, mode))
    }
    expect(low).toEqual([])
  })
}
