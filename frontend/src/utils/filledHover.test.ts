import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rolesRead, withSteps } from '@/testing/colourRoles'
import { srcSources } from '@/testing/srcFiles'

// White text on a filled colour hovers to another fill that white still reads on. A hover to a step
// that one colour mode draws pale leaves the white text unreadable there: light turns 800-950 into tints (white on
// emerald-800 1.28:1) and slate and gray into its grounds, and 50-400 are pale in default and dark.

const SRC = join(process.cwd(), 'src')
const INDEX_CSS = readFileSync(join(SRC, 'index.css'), 'utf8')

const HUES = 'primary|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const WHITE_TEXT = /(?<![\w:/-])text-white(?:\/\d{1,3})?(?![\w/-])/
const PALE_HOVER = new RegExp(
  String.raw`(?<![\w:/-])(?:[\w-]+:)*hover:(?:[\w-]+:)*bg-(?:white|(?:slate|gray)-\d{2,3}|(?:${HUES})-(?:50|100|200|300|400|800|900|950))(?:/\d{1,3})?(?![\w/-])`,
)

// The class strings of a file: each quoted literal on one line; a template's ${...} literals count on their own and the
// rest of the template as one more, so the two branches of a choice are never read as one string.
function classStrings(text: string): { s: string; line: number }[] {
  const out: { s: string; line: number }[] = []
  for (const m of text.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
    const line = text.slice(0, m.index).split('\n').length
    if (m[1] !== '`' || !m[2].includes('${')) {
      out.push({ s: m[2], line })
      continue
    }
    const inner = [...m[2].matchAll(/(["'])((?:(?!\1)[^\\]|\\.)*)\1/g)].map((x) => x[2])
    for (const s of inner) out.push({ s, line })
    out.push({ s: m[2].replace(/(["'])((?:(?!\1)[^\\]|\\.)*)\1/g, ' ').replace(/\$\{[^}]*\}/g, ' '), line })
  }
  return out
}

// a class string with its colour roles read as steps, white text among them (text-fg-on-critical-solid)
const paleHover = (s: string) => {
  const steps = withSteps(s)
  return WHITE_TEXT.test(steps) ? PALE_HOVER.exec(steps)?.[0] : undefined
}

describe('the hover of a filled colour under white text', () => {
  it('no white text hovers to a step a colour mode draws pale', () => {
    const found: string[] = []
    let white = 0
    for (const { rel: at, text } of srcSources().filter((f) => /\.tsx?$/.test(f.rel))) {
      for (const { s, line } of classStrings(text)) {
        if (WHITE_TEXT.test(withSteps(s))) white += 1
        const hover = paleHover(s)
        if (hover) found.push(`${at}:${line} ${hover}`)
      }
    }
    expect(found).toEqual([])
    expect(white, 'class strings with white text were read').toBeGreaterThan(0)
    expect(rolesRead).toBeGreaterThan(40)
  }, 30_000)

  // The other filled buttons are .btn-primary and .btn-danger, whose hover is a fill of its own (a point-colour mode's
  // is the accent's pressed one): their words on that fill are measured in every colour mode.
  it('the words on a hovered .btn-primary and .btn-danger read at 4.5:1 in every mode, Carrot\'s primary by name', () => {
    expect(readFileSync(join(SRC, 'ui-components.css'), 'utf8')).toMatch(/\.btn-danger \{\s*@apply bg-bg-critical-solid-pressed hover:bg-bg-critical-solid-strong text-white;/)
    expect(INDEX_CSS).toMatch(/\.btn-primary \{\s*@apply bg-bg-brand-solid hover:bg-bg-brand-solid-pressed text-white;/)
    expect(readFileSync(join(SRC, 'ui-theme.css'), 'utf8')).toMatch(/:is\(:hover, :active\):not\(:disabled\) \{\s*background-color: var\(--ui-brand-pressed\);/)
    const dir = mkdtempSync(join(tmpdir(), 'contrast-'))
    try {
      const out = join(dir, 'pairs.json')
      execFileSync(process.execPath, [join(process.cwd(), 'scripts', 'token-contrast.mjs'), '--json', out], { stdio: 'pipe' })
      const rows = (JSON.parse(readFileSync(out, 'utf8')) as { pairs: { id: string; mode: string; ratio: number; need: number; exception?: string }[] }).pairs
        .filter((r) => r.id === 'primary button, hovered' || r.id === 'danger button, hovered')
      expect(rows).toHaveLength(16)
      expect(rows.filter((r) => r.ratio < r.need && !r.exception)).toEqual([])
      expect(rows.filter((r) => r.exception).map((r) => `${r.mode} ${r.id}`)).toEqual(['carrot primary button, hovered', 'carrot-dark primary button, hovered'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('reads the hover a white-text button had before as pale, and the two branches of a choice apart', () => {
    const before = 'rounded-lg bg-bg-positive-solid-pressed px-3 text-white hover:bg-emerald-800 disabled:opacity-50'
    expect(PALE_HOVER.test(before) && WHITE_TEXT.test(before)).toBe(true)
    expect(paleHover('btn bg-bg-warning-solid-pressed hover:bg-bg-warning-solid-strong text-white')).toBeUndefined()
    // written by role: a tint under white is pale in light, whichever way the white is named
    expect(paleHover('bg-bg-positive-solid-pressed text-white hover:bg-bg-positive-tint')).toBe('hover:bg-emerald-900')
    expect(paleHover('bg-bg-critical-solid text-fg-on-critical-solid hover:bg-bg-layer-default-pressed')).toBe('hover:bg-slate-700')
    const choice = 'className={`h-8 ${on ? \'bg-bg-brand-solid text-white\' : \'text-fg-neutral-muted hover:bg-bg-layer-default\'}`}'
    expect(classStrings(choice).map((c) => c.s)).toEqual(['bg-bg-brand-solid text-white', 'text-fg-neutral-muted hover:bg-bg-layer-default', 'h-8  '])
  })
})
