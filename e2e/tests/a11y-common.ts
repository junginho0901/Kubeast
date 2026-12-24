import AxeBuilder from '@axe-core/playwright'
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'

import { settled } from './contrast'

// What the keyboard and screen-reader specs share: the three checks every screen gets (axe, no sideways scroll, Tab never
// drops the focus on the page body) at 1440 and 390 in light and dark, and "is this element on top where it is drawn".

export const WIDTHS = [1440, 390]
export const MODES = ['light', 'dark']

export async function colorMode(page: Page, mode: string): Promise<void> {
  await page.evaluate((m) => localStorage.setItem('kubeast.colorMode', m), mode)
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-color-mode', mode)
}

export async function noSideScroll(page: Page, where: string): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: `sideways scroll: ${where}` }).toBeLessThanOrEqual(0)
}

export async function axeClean(page: Page, where: string, include?: string): Promise<void> {
  const axe = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
  const found = await (include ? axe.include(include) : axe).analyze()
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`), `axe: ${where}`).toEqual([])
}

/** Presses Tab up to 30 times, fewer on a screen with fewer stops. The focus may be on the body once, right after the last
 *  stop of the document (the browser takes it there; where the first Tab starts from is the browser's choice). With fewer
 *  presses than stops, a page whose Tab order is whole cannot reach the body twice. */
export async function tabStaysOnPage(page: Page, where: string): Promise<void> {
  const at = () => page.evaluate(() => {
    const stops = Array.from(document.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]'))
      .filter((e) => e.tabIndex >= 0 && !(e as HTMLButtonElement).disabled && !e.closest('[inert]') && e.getClientRects().length > 0 && e.checkVisibility({ visibilityProperty: true }))
    const active = document.activeElement
    return { stops: stops.length, body: !active || active === document.body, last: active === stops[stops.length - 1] }
  })
  const { stops } = await at()
  expect(stops, `Tab stops: ${where}`).toBeGreaterThan(1)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  let wasLast = false
  let fell = false
  for (let i = 0; i < Math.min(30, stops - 1); i++) {
    await page.keyboard.press('Tab')
    const now = await at()
    expect(!now.body || (wasLast && !fell), `Tab ${i + 1} fell to the page: ${where}`).toBe(true)
    fell ||= now.body
    wasLast = now.last
  }
}

/** The three checks at both widths in both modes. `ready` waits for the screen after each reload. */
export async function commonChecks(page: Page, info: TestInfo, name: string, ready: () => Promise<void>): Promise<void> {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    for (const mode of MODES) {
      const where = `${name} ${width} ${mode}`
      await colorMode(page, mode)
      await ready()
      // the side menu's groups fold and open: half-way they lie over each other
      await settled(page)
      await axeClean(page, where)
      await noSideScroll(page, where)
      await tabStaysOnPage(page, where)
      await info.attach(where, { body: await page.screenshot(), contentType: 'image/png' })
    }
  }
}

/** Words drawn in an svg with an edge around each letter: the edge is painted first and the ink reads against it (4.5:1). */
export async function edgedWords(page: Page, selector: string, where: string): Promise<void> {
  const words = page.locator(selector)
  await expect.poll(() => words.count(), { message: `no words to check: ${where}` }).toBeGreaterThan(0)
  const found = await words.evaluateAll((els) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const luminance = (color: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    return els.map((el) => {
      const s = getComputedStyle(el)
      const [hi, lo] = [luminance(s.fill), s.stroke === 'none' ? luminance(s.fill) : luminance(s.stroke)].sort((a, b) => b - a)
      return { edgeFirst: s.stroke !== 'none' && s.paintOrder.startsWith('stroke'), ratio: (hi + 0.05) / (lo + 0.05) }
    })
  })
  for (const f of found) {
    expect(f.edgeFirst, `the edge is painted under the letters: ${where}`).toBe(true)
    expect(f.ratio, `ink on its edge: ${where}`).toBeGreaterThanOrEqual(4.5)
  }
}

/** Whether the middle of `target` is inside `target` for the pointer, that is, nothing is drawn over it. */
export async function onTop(target: Locator): Promise<boolean> {
  return target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return !!at && el.contains(at)
  })
}

export async function insideViewport(page: Page, target: Locator, where: string): Promise<void> {
  const box = (await target.boundingBox())!
  const view = page.viewportSize()!
  expect(box.x, `${where}: left`).toBeGreaterThanOrEqual(0)
  expect(box.y, `${where}: top`).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width, `${where}: right`).toBeLessThanOrEqual(view.width)
  expect(box.y + box.height, `${where}: bottom`).toBeLessThanOrEqual(view.height)
}

/** Tab (at most `limit` times) until the focused element matches `selector` or sits inside one that does. */
export async function tabTo(page: Page, selector: string, limit = 60): Promise<void> {
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab')
    if (await page.evaluate((s) => !!document.activeElement?.closest(s), selector)) return
  }
  throw new Error(`Tab did not reach ${selector} in ${limit} presses`)
}
