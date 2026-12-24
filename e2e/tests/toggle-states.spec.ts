import { test, expect } from '@playwright/test'

// A pressed toggle (aria-pressed) is told from a released one in every colour mode (DESIGN.md "Colour modes"). The
// shared part classes are drawn on a page of the app, so its stylesheet applies, and the computed colours compared:
// a control by its ground or its words, in High contrast by its edge too; a word that picks a value by its weight and line.

const MODES = ['default', 'dark', 'light', 'hc', 'carrot', 'carrot-dark', 'green', 'green-dark']
// [name, markup with {p} where aria-pressed goes, 'fill' or 'word']
const SAMPLES: [string, string, 'fill' | 'word'][] = [
  ['secondary button', '<button class="btn btn-secondary" {p}>Toggle</button>', 'fill'],
  ['secondary header helper', '<button class="btn btn-primary seed-secondary" {p}>Toggle</button>', 'fill'],
  ['row button', '<button class="btn-row" {p}>Toggle</button>', 'fill'],
  ['icon button', '<button class="btn-icon" {p}>x</button>', 'fill'],
  ['button in a badge', '<span class="badge badge-neutral"><button class="h-6 rounded-md px-2" {p}>Toggle</button></span>', 'fill'],
  ['chip', '<button class="chip" {p}>Toggle</button>', 'fill'],
  ['segment', '<div class="seg"><button {p}>Toggle</button></div>', 'fill'],
  ['tab', '<div class="tabs"><button {p}>Toggle</button></div>', 'fill'],
  ['menu item', '<div class="menu"><button class="menu-item" {p}>Toggle</button></div>', 'fill'],
  ['list row', '<button class="list-row" {p}>Toggle</button>', 'fill'],
  ['tile', '<button class="tile" {p}>Toggle</button>', 'fill'],
  ['choice card', '<button class="choice-card" {p}>Toggle</button>', 'fill'],
  ['link button', '<button class="link-button" {p}>Toggle</button>', 'word'],
  ['table row name', '<button data-testid="table-row-select" class="text-fg-brand" {p}>Toggle</button>', 'word'],
  ['chart row name', '<button data-testid="barchart-select" class="text-fg-neutral-muted" {p}>Toggle</button>', 'word'],
]

test('a pressed toggle is told from a released one in every colour mode', async ({ page }) => {
  await page.goto('/account')
  for (const mode of MODES) {
    await page.evaluate((m) => localStorage.setItem('kubeast.colorMode', m), mode)
    await page.reload()
    await expect(page.locator('main h1')).toBeVisible()
    const ground = mode.startsWith('carrot') || mode.startsWith('green') ? (mode.endsWith('-dark') ? 'dark' : 'light') : mode
    expect(await page.evaluate(() => document.documentElement.dataset.colorMode ?? 'default')).toBe(ground)
    const same = await page.evaluate(({ samples, hc }) => {
      const host = document.createElement('div')
      document.body.append(host)
      const still = document.createElement('style')
      still.textContent = '* { transition: none !important; }'
      document.head.append(still)
      const look = (markup: string, pressed: boolean) => {
        host.innerHTML = markup.replace('{p}', `aria-pressed="${pressed}"`)
        const el = host.querySelector('[aria-pressed]')!
        const s = getComputedStyle(el)
        return {
          fill: `${s.backgroundColor} ${s.color}`,
          edge: `${s.boxShadow} ${s.borderTopColor} ${s.borderBottomColor}`,
          word: `${s.fontWeight} ${s.textDecorationLine}`,
        }
      }
      const out: string[] = []
      for (const [name, markup, kind] of samples) {
        const off = look(markup, false)
        const on = look(markup, true)
        if (off[kind] === on[kind]) out.push(`${name}: ${kind}`)
        if (hc && kind === 'fill' && off.edge === on.edge) out.push(`${name}: edge`)
      }
      host.remove()
      still.remove()
      return out
    }, { samples: SAMPLES, hc: mode === 'hc' })
    expect.soft(same, `${mode}: pressed and released look the same`).toEqual([])
  }
})
