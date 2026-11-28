import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// White text on a filled colour hovers with hover-shade (index.css), a shade laid over the fill. A hover to a step
// that one colour mode draws pale leaves the white text unreadable there: light turns 800-950 into tints (white on
// emerald-800 1.28:1) and slate and gray into its grounds, and 50-400 are pale in default and dark.

const SRC = join(process.cwd(), 'src')
const INDEX_CSS = readFileSync(join(SRC, 'index.css'), 'utf8')
// the sign-in pages keep the default mode in every mode, where 800-950 stay dark
const SIGN_IN = ['pages/Login.tsx', 'pages/Setup.tsx', 'pages/setup/', 'components/PendingApproval.tsx', 'components/login/']

const HUES = 'primary|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const WHITE_TEXT = /(?<![\w:/-])text-white(?:\/\d{1,3})?(?![\w/-])/
const PALE_HOVER = new RegExp(
  String.raw`(?<![\w:/-])(?:[\w-]+:)*hover:(?:[\w-]+:)*bg-(?:white|(?:slate|gray)-\d{2,3}|(?:${HUES})-(?:50|100|200|300|400|800|900|950))(?:/\d{1,3})?(?![\w/-])`,
)

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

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

describe('the hover of a filled colour under white text', () => {
  it('index.css gives hover-shade its shade', () => {
    expect(INDEX_CSS).toMatch(/--color-control-hover-shade:\s*rgb\(0 0 0 \/ \d+%\)/)
    expect(INDEX_CSS).toMatch(/\.hover-shade:not\(:disabled\):not\(\[aria-disabled='true'\]\):hover \{\s*background-image: linear-gradient\(var\(--color-control-hover-shade\)/)
  })

  it('no white text hovers to a step a colour mode draws pale', () => {
    const found: string[] = []
    const shaded: string[] = []
    for (const file of sources(SRC)) {
      const at = relative(SRC, file)
      if (SIGN_IN.some((p) => at.startsWith(p))) continue
      for (const { s, line } of classStrings(readFileSync(file, 'utf8'))) {
        if (!WHITE_TEXT.test(s)) continue
        const hover = s.match(PALE_HOVER)
        if (hover) found.push(`${at}:${line} ${hover[0]}`)
        if (/(?<![\w:/-])hover-shade(?![\w-])/.test(s)) shaded.push(at)
      }
    }
    expect(found).toEqual([])
    // the scan read the buttons that take the shade (Approve, Approve as Member, Rollback)
    expect(shaded.length).toBeGreaterThanOrEqual(5)
  })

  it('reads the hover a white-text button had before as pale, and the two branches of a choice apart', () => {
    const before = 'rounded-lg bg-emerald-600 px-3 text-white hover:bg-emerald-800 disabled:opacity-50'
    expect(PALE_HOVER.test(before) && WHITE_TEXT.test(before)).toBe(true)
    expect(PALE_HOVER.test('btn bg-amber-700 hover-shade text-white')).toBe(false)
    const choice = 'className={`h-8 ${on ? \'bg-primary-600 text-white\' : \'text-slate-400 hover:bg-slate-800\'}`}'
    expect(classStrings(choice).map((c) => c.s)).toEqual(['bg-primary-600 text-white', 'text-slate-400 hover:bg-slate-800', 'h-8  '])
  })
})
