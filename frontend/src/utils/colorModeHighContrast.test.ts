import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rolesRead, withSteps } from '@/testing/colourRoles'
import { srcSources } from '@/testing/srcFiles'
import { COLOR_MODE_KEY, COLOR_MODES, forgetColorModeChoiceMadeHere, getColorMode, restoreColorMode, setColorMode } from './colorMode'

// The High contrast colour mode (DESIGN.md "High contrast", WCAG 2.2 SC 1.4.6): chosen like the other modes and kept
// in the browser, and its tokens read 7:1 for text (4.5:1 for large text, 3:1 for controls and graphics) with no
// browser, from index.css over Tailwind's palette, by the token contrast check's own reading.

describe('the High contrast mode is a fourth colour mode', () => {
  let store: Map<string, string>
  let dataset: Record<string, string>

  beforeEach(() => {
    store = new Map()
    dataset = {}
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
    vi.stubGlobal('document', { documentElement: { dataset } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is the fourth of the modes the Account page lists, the accent modes after it', () => {
    expect(COLOR_MODES).toEqual(['default', 'dark', 'light', 'hc', 'carrot', 'carrot-dark', 'green', 'green-dark'])
  })

  it('is kept in the browser and put on <html>, and read back', () => {
    setColorMode('hc')
    expect(store.get(COLOR_MODE_KEY)).toBe('hc')
    expect(dataset.colorMode).toBe('hc')
    expect(getColorMode()).toBe('hc')
  })

  it('is put on <html> at the app start when public/color-mode.js did not', () => {
    store.set(COLOR_MODE_KEY, 'hc')
    restoreColorMode()
    expect(dataset.colorMode).toBe('hc')
  })

  it('is set before the first paint by public/color-mode.js from the same key', () => {
    const src = readFileSync(join(process.cwd(), 'public', 'color-mode.js'), 'utf8')
    const html: { dataset: Record<string, string> } = { dataset: {} }
    vi.stubGlobal('document', { documentElement: html })
    store.set('kubeast.colorMode', 'hc')
    new Function(src)()
    expect(html.dataset.colorMode).toBe('hc')
    store.set('kubeast.colorMode', 'sepia')
    html.dataset = {}
    new Function(src)()
    expect(html.dataset.colorMode).toBeUndefined()
  })
})

describe('the system asking for more contrast (prefers-contrast: more)', () => {
  let store: Map<string, string>
  let dataset: Record<string, string>
  const system = (more: boolean) =>
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: more && q === '(prefers-contrast: more)' }) })

  beforeEach(() => {
    store = new Map()
    dataset = {}
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    })
    vi.stubGlobal('document', { documentElement: { dataset } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('gives High contrast as the first mode when nothing was chosen', () => {
    system(true)
    expect(getColorMode()).toBe('hc')
    restoreColorMode()
    expect(dataset.colorMode).toBe('hc')
  })

  it('gives the default when it does not ask, or nothing can be asked', () => {
    system(false)
    expect(getColorMode()).toBe('default')
    vi.unstubAllGlobals()
    vi.stubGlobal('localStorage', { getItem: () => null })
    expect(getColorMode()).toBe('default')
  })

  it('is followed while the console is open (the system setting changes) only while nothing was chosen', () => {
    const handlers: (() => void)[] = []
    let more = false
    vi.stubGlobal('window', {
      matchMedia: () => ({
        get matches() {
          return more
        },
        addEventListener: (_type: string, handler: () => void) => void handlers.push(handler),
      }),
    })
    restoreColorMode()
    restoreColorMode()
    expect(handlers).toHaveLength(1)
    expect(dataset.colorMode).toBeUndefined()
    more = true
    handlers[0]()
    expect(dataset.colorMode).toBe('hc')
    expect(getColorMode()).toBe('hc')
    more = false
    handlers[0]()
    expect(dataset.colorMode).toBeUndefined()
    expect(getColorMode()).toBe('default')
    setColorMode('light')
    more = true
    handlers[0]()
    expect(dataset.colorMode).toBe('light')
    expect(getColorMode()).toBe('light')
  })

  it('keeps a choice made while the browser keeps nothing (storage blocked) over the system', () => {
    system(true)
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    })
    expect(getColorMode()).toBe('hc')
    setColorMode('default')
    expect(getColorMode()).toBe('default')
    expect(dataset.colorMode).toBeUndefined()
    forgetColorModeChoiceMadeHere()
    expect(getColorMode()).toBe('hc')
  })

  it('keeps the newest choice when the browser reads but will not write (quota), and paints hc first with storage blocked', () => {
    system(true)
    vi.stubGlobal('localStorage', {
      getItem: () => 'hc',
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    })
    setColorMode('dark')
    expect(dataset.colorMode).toBe('dark')
    expect(getColorMode()).toBe('dark')
    forgetColorModeChoiceMadeHere()
    expect(getColorMode()).toBe('hc')

    const src = readFileSync(join(process.cwd(), 'public', 'color-mode.js'), 'utf8')
    const html: { dataset: Record<string, string> } = { dataset: {} }
    vi.stubGlobal('document', { documentElement: html })
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked')
      },
    })
    new Function('document', 'localStorage', 'window', src)(
      (globalThis as { document?: unknown }).document,
      (globalThis as { localStorage?: unknown }).localStorage,
      (globalThis as { window?: unknown }).window,
    )
    expect(html.dataset.colorMode).toBe('hc')
  })

  it('never overrides a choice, the default included', () => {
    system(true)
    for (const mode of ['default', 'dark', 'light'] as const) {
      setColorMode(mode)
      expect(getColorMode()).toBe(mode)
      expect(store.get(COLOR_MODE_KEY)).toBe(mode)
      restoreColorMode()
      expect(dataset.colorMode).toBe(mode === 'default' ? undefined : mode)
    }
  })

  it('is followed by public/color-mode.js before the first paint only while nothing was chosen', () => {
    const src = readFileSync(join(process.cwd(), 'public', 'color-mode.js'), 'utf8')
    const run = (stored: string | null) => {
      const html: { dataset: Record<string, string> } = { dataset: {} }
      vi.stubGlobal('document', { documentElement: html })
      vi.stubGlobal('localStorage', { getItem: () => stored })
      system(true)
      new Function('document', 'localStorage', 'window', src)(
        (globalThis as { document?: unknown }).document,
        (globalThis as { localStorage?: unknown }).localStorage,
        (globalThis as { window?: unknown }).window,
      )
      return html.dataset.colorMode
    }
    expect(run(null)).toBe('hc')
    expect(run('sepia')).toBe('hc')
    expect(run('default')).toBeUndefined()
    expect(run('light')).toBe('light')
  })
})

describe('the High contrast tokens', () => {
  type Colour = { r: number; g: number; b: number; a: number }
  const check = createRequire(import.meta.url)(join(process.cwd(), 'scripts', 'token-contrast.mjs')) as {
    modeVars: (theme: string, index: string, mode: string) => { vars: Map<string, string> }
    tokenColour: (spec: string, vars: Map<string, string>) => Colour
    ratio: (fg: Colour, bg: Colour) => number
  }
  const theme = readFileSync(join(process.cwd(), 'node_modules', 'tailwindcss', 'theme.css'), 'utf8')
  const index = readFileSync(join(process.cwd(), 'src', 'index.css'), 'utf8')
  const { vars } = check.modeVars(theme, index, 'hc')
  const at = (fg: string, bg: string) => check.ratio(check.tokenColour(fg, vars), check.tokenColour(bg, vars))

  const SURFACES = ['slate-900', 'slate-800', 'slate-700']
  const TEXT = ['ink', 'slate-100', 'slate-200', 'slate-300', 'slate-400', 'slate-500', 'primary-400', 'red-400', 'red-300', 'amber-300', 'emerald-300', 'green-400', 'yellow-400']

  it('hold every text step on the page, a card and a selected row to 7:1', () => {
    const below: string[] = []
    for (const bg of SURFACES) for (const fg of TEXT) if (at(fg, bg) < 7) below.push(`${fg} on ${bg} ${at(fg, bg).toFixed(2)}`)
    expect(below).toEqual([])
  })

  it('keep white under 7:1 on the fills that carry white text', () => {
    const below: string[] = []
    for (const fill of ['primary-600', 'primary-700', 'red-600', 'red-700', 'green-600', 'green-700', 'emerald-600', 'emerald-700', 'amber-600', 'amber-700']) {
      if (at('#ffffff', fill) < 7) below.push(`white on ${fill} ${at('#ffffff', fill).toFixed(2)}`)
    }
    expect(below).toEqual([])
  })

  it('hold a control boundary, a focus ring and the data colours to 3:1 on a card', () => {
    const below: string[] = []
    const graphics = ['control', 'primary-400', 'mark-healthy', 'mark-warning', 'state-crit', 'state-info', 'neutral', ...Array.from({ length: 10 }, (_, i) => `series-${i + 1}`)]
    for (const fg of graphics) if (at(fg, 'slate-800') < 3) below.push(`${fg} ${at(fg, 'slate-800').toFixed(2)}`)
    expect(below).toEqual([])
  })

  it("are judged by the token contrast check at 7:1 for text and 4.5:1 for large text, the other modes at 4.5 and 3 (scripts/token-contrast.mjs)", () => {
    const scripts = createRequire(import.meta.url)(join(process.cwd(), 'scripts', 'token-contrast.mjs')) as {
      judge: (pair: { id: string; fg: string; bg: string[]; kind: string }, mode: string, mv: unknown) => { need: number | null }
    }
    const needs = (mode: string) =>
      ['text', 'large', 'nontext', 'decorative'].map((kind) => scripts.judge({ id: kind, fg: 'ink', bg: ['slate-800'], kind }, mode, check.modeVars(theme, index, mode)).need)
    expect(needs('hc')).toEqual([7, 4.5, 3, null])
    expect(needs('dark')).toEqual([4.5, 3, 3, null])
    expect(needs('light')).toEqual([4.5, 3, 3, null])
  })

  it('keep the focus ring and the mark of a selection at 3:1 where they are drawn', () => {
    const below: string[] = []
    // the only focus mark of a field with no browser outline, the console's outline, and the edge a selected fill gets
    for (const bg of ['slate-900', 'slate-800', 'slate-700']) {
      if (at('primary-400', bg) < 3) below.push(`focus ring on ${bg} ${at('primary-400', bg).toFixed(2)}`)
      if (at('primary-300', bg) < 3) below.push(`selected edge on ${bg} ${at('primary-300', bg).toFixed(2)}`)
    }
    // primary-600 is the dark fill under white text: as a ring or an outline it is below 3:1 on the black
    expect(at('primary-600', 'slate-900')).toBeLessThan(3)
    expect(below).toEqual([])
  })

  it('are drawn with no ring or outline in primary-600 or -700 on a console screen, and a selected fill takes an edge in this mode', () => {
    const signIn = ['pages/Login.tsx', 'pages/Setup.tsx', 'pages/setup/', 'components/PendingApproval.tsx', 'components/login/']
    const found: string[] = []
    let marks = 0
    // read by the step a role names: ring-bg-brand-solid is ring-primary-600
    const dark = (line: string) => /(?:ring|outline|accent)-primary-[67]00(?![\w-])/.test(line)
    // a form field's boundary is `control` (3:1 in every mode); slate-600 is the hover surface and 2.3:1 in hc
    const faint = (line: string) => /(?<![\w-])border-slate-600(?![\w-])/.test(line) && /focus/.test(line) && !/accent-/.test(line)
    for (const { rel: name, text } of srcSources().filter((f) => /\.tsx?$/.test(f.rel))) {
      if (signIn.some((s) => name.startsWith(s))) continue
      withSteps(text).split('\n').forEach((line, i) => {
        if (/(?:ring|outline|accent)-primary-\d00/.test(line)) marks += 1
        if (dark(line)) found.push(`${name}:${i + 1}`)
        if (faint(line)) found.push(`${name}:${i + 1} (field boundary)`)
      })
    }
    expect(found).toEqual([])
    expect(marks, 'rings and outlines were read').toBeGreaterThan(20)
    expect(rolesRead).toBeGreaterThan(40)
    expect(['focus:ring-2 focus:ring-bg-brand-solid', 'outline-bg-brand-solid-pressed'].map((s) => dark(withSteps(s)))).toEqual([true, true])
    expect(faint(withSteps('border border-stroke-neutral-solid focus:outline-2'))).toBe(true)
    expect(index).toMatch(/:root\[data-color-mode='hc'\] :is\(\.bg-bg-brand-solid, \.bg-bg-brand-solid-pressed, \.btn-primary\)[^{]*\{\s*box-shadow:\s*inset 0 0 0 2px var\(--color-primary-300\)/)
    // outside the layers, where the utilities' shadows cannot take the edge away (the rule is not inside an @layer block)
    expect(index.indexOf('.btn-primary) {\n  box-shadow:')).toBeGreaterThan(index.indexOf('\n:root {'))
  }, 60_000)

  it('set color-scheme inside the base layer, where the light and hc blocks can replace it, and the static server revalidates color-mode.js', () => {
    // outside the layer a bare :root { color-scheme } beats every mode block (CSS Cascade 5)
    expect(index).not.toMatch(/\n:root\s*\{[^}]*color-scheme/)
    expect(index).toMatch(/:root\[data-color-mode='hc'\]\s*\{\s*color-scheme: dark;/)
    const nginx = readFileSync(join(process.cwd(), 'nginx.conf'), 'utf8')
    expect(nginx).toMatch(/location = \/color-mode\.js \{\s*add_header Cache-Control "no-cache";/)
  })

  it('are a different set from the dark mode, which keeps 4.5:1 text', () => {
    const dark = check.modeVars(theme, index, 'dark').vars
    expect(vars.get('--color-slate-900')).not.toBe(dark.get('--color-slate-900'))
    expect(check.ratio(check.tokenColour('slate-500', dark), check.tokenColour('slate-700', dark))).toBeLessThan(check.ratio(check.tokenColour('slate-500', vars), check.tokenColour('slate-700', vars)))
  })
})
