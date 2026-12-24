import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

// The colour modes and the text contrast reading shared by screen-consistency.spec.ts and color-mode.spec.ts.

export const MODES = ['default', 'dark', 'light', 'hc', 'carrot', 'carrot-dark', 'green', 'green-dark'] as const
// a mode with a point colour is light or dark on <html data-color-mode> (utils/colorMode.ts)
export const GROUND: Record<string, string> = { carrot: 'light', 'carrot-dark': 'dark', green: 'light', 'green-dark': 'dark' }
// The one text under 4.5:1 that is let through (DESIGN.md "Point colours"): Carrot primary button, white words.
const CARROT_FILLS = ['#ff6600', '#e14d00']
const isCarrotPrimaryWhite = async (page: Page, accent: string, n: { target: unknown; any: { data?: unknown }[] }) => {
  const d = (n.any[0]?.data ?? {}) as { fgColor?: string; bgColor?: string; fontSize?: string }
  if (accent !== 'carrot' || d.fgColor !== '#ffffff' || !CARROT_FILLS.includes(d.bgColor ?? '')) return false
  if (!(Number(/\(([\d.]+)px\)/.exec(d.fontSize ?? '')?.[1]) > 12)) return false
  return page.evaluate((sel) => !!document.querySelector(sel)?.closest('.btn-primary'), String((n.target as string[]).at(-1)))
}
// Colours and sizes are read once they have arrived: a button in transition is in neither of its two looks. What
// never ends (a spinner, a shimmer) is not waited for; anything else still running after 10 s fails the test.
export const settled = (page: Page) => page.waitForFunction(() => document.getAnimations()
  .every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity), undefined, { timeout: 10_000 })
// texts below the contrast WCAG asks for, as "where: text (fg on bg, ratio)"
export async function lowContrast(page: Page, where: string, include?: string, ran?: { enhanced: number }, mode?: string) {
  await settled(page)
  // High contrast is held to SC 1.4.6 (7:1, large text 4.5:1): axe's enhanced rule
  const enhanced = (await page.evaluate(() => document.documentElement.dataset.colorMode)) === 'hc'
  const builder = new AxeBuilder({ page }).withRules(enhanced ? ['color-contrast', 'color-contrast-enhanced'] : ['color-contrast'])
  const result = await (include ? builder.include(include) : builder).analyze()
  if (ran) ran.enhanced += [...result.passes, ...result.violations, ...result.incomplete].filter((r) => r.id === 'color-contrast-enhanced').length
  const accent = await page.evaluate(() => document.documentElement.dataset.accent ?? '')
  if (mode) expect(accent, `the point colour on ${where}`).toBe(GROUND[mode] ? mode.replace('-dark', '') : '')
  const let_ = new Set<object>()
  for (const v of result.violations) for (const n of v.nodes) if (await isCarrotPrimaryWhite(page, accent, n)) let_.add(n)
  return result.violations.flatMap((v) => v.nodes.filter((n) => !let_.has(n)).map((n) => {
    const d = (n.any[0]?.data ?? {}) as { fgColor?: string; bgColor?: string; contrastRatio?: number }
    return `${where}: ${v.id} ${n.target.join(' ')} (${d.fgColor} on ${d.bgColor}, ${d.contrastRatio}:1)`
  }))
}
