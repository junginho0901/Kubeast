import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error the checker is a plain script with no types
import { judge, modeVars, needFor } from '../../scripts/token-contrast.mjs'

// High contrast holds text to 7:1 (WCAG 2.2 SC 1.4.6), large text to 4.5:1 and a control or a graphic to 3:1. `npm run
// check:contrast` reports the same pairs in CI without failing the job, so this holds them where a failure stops the
// merge: every pair of scripts/token-pairs.json, read from the tokens of index.css over Tailwind's palette.

type Pair = { id: string; fg: string; bg: string | string[]; kind: string; modes?: string[]; fill?: string }
type Row = { id: string; kind: string; ratio: number; need: number | null; ok: boolean | null; fgHex: string; bgHex: string }

const ROOT = process.cwd()
const THEME_CSS = readFileSync(join(ROOT, 'node_modules/tailwindcss/theme.css'), 'utf8')
const INDEX_CSS = readFileSync(join(ROOT, 'src/index.css'), 'utf8')
const PAIRS: Pair[] = JSON.parse(readFileSync(join(ROOT, 'scripts/token-pairs.json'), 'utf8')).pairs

function rows(mode: string): Row[] {
  const vars = modeVars(THEME_CSS, INDEX_CSS, mode)
  return PAIRS.filter((p) => !p.modes || p.modes.includes(mode)).map((p) => judge(p, mode, vars) as Row)
}

describe('high contrast token pairs', () => {
  it('holds each kind to its line: text 7, large text 4.5, controls and graphics 3', () => {
    expect([needFor('text', 'contrast'), needFor('large', 'contrast'), needFor('nontext', 'contrast')]).toEqual([7, 4.5, 3])
    expect([needFor('text', 'light'), needFor('large', 'light'), needFor('nontext', 'light')]).toEqual([4.5, 3, 3])
  })

  it('has no pair under its line', () => {
    const contrast = rows('contrast')
    expect(contrast.length).toBeGreaterThan(50)
    expect(contrast.filter((r) => r.ok === false).map((r) => `${r.id}: ${r.ratio} < ${r.need}`)).toEqual([])
  })

  it('reads the text pairs against 7, not the 4.5 of the other modes', () => {
    const text = rows('contrast').filter((r) => r.kind === 'text')
    expect(text.length).toBeGreaterThan(30)
    expect(Math.min(...text.map((r) => r.ratio))).toBeGreaterThanOrEqual(7)
    expect(new Set(text.map((r) => r.need))).toEqual(new Set([7]))
  })

  it('holds each of the ten chart series to 3:1 on a card', () => {
    const series = rows('contrast').filter((r) => r.id.startsWith('series-'))
    expect(series).toHaveLength(10)
    expect(series.filter((r) => !r.ok)).toEqual([])
  })

  it('leaves the series pairs out of the other modes, whose series are the values they had', () => {
    for (const mode of ['default', 'dark', 'light']) expect(rows(mode).filter((r) => r.id.startsWith('series-'))).toEqual([])
  })
})
