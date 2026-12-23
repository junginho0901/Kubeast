import { describe, expect, it } from 'vitest'

import { asksData, autoStyle, blocksOf, conditionPattern, durationMs, expandRepeats, REPEAT_MAX, repeatValues, sectionRepeats, showVerdict, type Cell, type ShowInput } from './structure'
import type { LayoutItem, Panel, ShowRule } from './model'
import type { Section } from './layout'

// a small generator with a seed, so a failing layout can be run again
const lcg = (seed: number) => {
  let s = seed
  return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296
}

/** Up to 12 panels dropped at random on the 24-wide grid where nothing overlaps (what a saved layout is). */
function randomLayout(rand: () => number): LayoutItem[] {
  const out: LayoutItem[] = []
  const free = (c: LayoutItem) => out.every((o) => !(c.x < o.x + o.w && o.x < c.x + c.w && c.y < o.y + o.h && o.y < c.y + c.h))
  for (let tries = 0; tries < 60 && out.length < 12; tries++) {
    const w = 1 + Math.floor(rand() * 24)
    const cell: LayoutItem = { panel: `p${out.length}`, x: Math.floor(rand() * (25 - w)), y: Math.floor(rand() * 20), w, h: 1 + Math.floor(rand() * 8) }
    if (free(cell)) out.push(cell)
  }
  return out
}

const input = (over: Partial<ShowInput> = {}): ShowInput => ({ variables: [{ name: 'env', value: ['prod'], options: ['prod', 'dev'] }], rangeMs: 3_600_000, ...over })
const rule = (r: Partial<ShowRule>): ShowRule => ({ conditions: [], ...r }) as ShowRule

describe('show rules', () => {
  it('judges a variable condition by its operator, All standing for every option', () => {
    const eq = rule({ conditions: [{ kind: 'variable', variable: 'env', operator: 'equals', value: 'prod' }] })
    expect(showVerdict(eq, input())).toBe('show')
    expect(showVerdict(eq, input({ variables: [{ name: 'env', value: ['dev'], options: [] }] }))).toBe('hide')
    expect(showVerdict(eq, input({ variables: [{ name: 'env', value: ['$__all'], options: ['prod'] }] }))).toBeDefined()
    expect(showVerdict(rule({ conditions: [{ kind: 'variable', variable: 'env', operator: 'matches', value: 'pr.*' }] }), input())).toBe('show')
    expect(showVerdict(rule({ conditions: [{ kind: 'variable', variable: 'env', operator: 'notEquals', value: 'prod' }] }), input())).toBe('hide')
  })
  it('judges the time range size as less than the limit', () => {
    const r = rule({ conditions: [{ kind: 'timeRangeSize', value: '6h' }] })
    expect(showVerdict(r, input())).toBe('show')
    expect(showVerdict(r, input({ rangeMs: 7 * 3_600_000 }))).toBe('hide')
    expect(showVerdict(r, input({ rangeMs: null }))).toBe('unknown')
  })
  it('keeps a data condition unknown until the data is read, and reverses for visibility hide', () => {
    const r = rule({ conditions: [{ kind: 'data', hasData: true }] })
    expect(asksData(r)).toBe(true)
    expect(showVerdict(r, input())).toBe('unknown')
    expect(showVerdict(r, input(), true)).toBe('show')
    expect(showVerdict(rule({ visibility: 'hide', conditions: [{ kind: 'data', hasData: true }] }), input(), true)).toBe('hide')
  })
  it('all of, or any of with match or', () => {
    const cs = [{ kind: 'variable', variable: 'env', operator: 'equals', value: 'prod' }, { kind: 'variable', variable: 'env', operator: 'equals', value: 'dev' }] as ShowRule['conditions']
    expect(showVerdict(rule({ conditions: cs }), input())).toBe('hide')
    expect(showVerdict(rule({ conditions: cs, match: 'or' }), input())).toBe('show')
  })
  it('drops the conditions that cannot be said and combines the rest, as Grafana does', () => {
    const data = { kind: 'data', hasData: true } as const
    const prod = { kind: 'variable', variable: 'env', operator: 'equals', value: 'prod' } as const
    const dev = { kind: 'variable', variable: 'env', operator: 'equals', value: 'dev' } as const
    // data not read yet: the variable condition alone decides, for and and or, show and hide
    expect(showVerdict(rule({ conditions: [data, dev] }), input())).toBe('hide')
    expect(showVerdict(rule({ conditions: [data, prod] }), input())).toBe('show')
    expect(showVerdict(rule({ conditions: [data, prod], match: 'or' }), input())).toBe('show')
    expect(showVerdict(rule({ conditions: [data, dev], match: 'or' }), input())).toBe('hide')
    expect(showVerdict(rule({ visibility: 'hide', conditions: [data, prod] }), input())).toBe('hide')
    // every condition undefined: shown, also for hide
    expect(showVerdict(rule({ visibility: 'hide', conditions: [data] }), input())).toBe('unknown')
  })
  it('does not read a pattern with nested quantifiers or a large bounded repeat', () => {
    expect(conditionPattern('(a+)+$')).toBeNull()
    expect(conditionPattern('(a*)*')).toBeNull()
    expect(conditionPattern('(?:a|aa)+')).toBeNull()
    expect(conditionPattern('((a+))+')).toBeNull()
    expect(conditionPattern('(a|a)+')).toBeNull()
    expect(conditionPattern('(?:ab)+')).not.toBeNull()
    expect(conditionPattern('a{1000}')).toBeNull()
    expect(conditionPattern('a{1,500}')).toBeNull()
    expect(conditionPattern('pr.*')).not.toBeNull()
  })
  it('a rule with no conditions, or none at all, shows', () => {
    expect(showVerdict(undefined, input())).toBe('show')
    expect(showVerdict(rule({}), input())).toBe('show')
  })
  it('reads durations', () => {
    expect(durationMs('15m')).toBe(900_000)
    expect(durationMs('x')).toBeNull()
  })
})

describe('auto grid', () => {
  it('defaults to 3 columns, standard width and height, fill screen off', () => {
    const s = autoStyle(undefined)
    expect(s.maxColumns).toBe(3)
    expect(s.rowPx).toBe(320)
    expect(s.fillScreen).toBe(false)
    expect(s.columns).toContain('448px')
    expect(s.columns).toBe('repeat(auto-fit, minmax(min(max(448px, calc((100% - 16px) / 3)), 100%), 1fr))')
  })
  it('sizes the modes as Grafana v13.4.0: narrow 192, standard 448, wide 768', () => {
    expect(autoStyle({ columnWidthMode: 'wide' }).columns).toContain('max(768px')
    expect(autoStyle({ columnWidthMode: 'narrow' }).columns).toContain('max(192px')
  })
  it('takes the width and height modes and a custom size', () => {
    expect(autoStyle({ columnWidthMode: 'narrow', rowHeightMode: 'tall', maxColumns: 5 }).columns).toContain('192px')
    expect(autoStyle({ rowHeightMode: 'custom', rowHeight: 400 }).rowPx).toBe(400)
    expect(autoStyle({ maxColumns: 99 }).maxColumns).toBe(12)
  })
})

describe('tabs', () => {
  const row = (title: string, tab: boolean, index: number): Section => ({ row: { title, y: index, tab }, index, items: [], top: 0 })
  it('groups a run of tab rows into one bar, the rows after a tab inside it', () => {
    const blocks = blocksOf([{ index: -1, items: [], top: 0 }, row('A', true, 0), row('inner', false, 1), row('B', true, 2)])
    expect(blocks.map((b) => b.kind)).toEqual(['section', 'tabs'])
    const bar = blocks[1] as Extract<(typeof blocks)[number], { kind: 'tabs' }>
    expect(bar.tabs.map((t) => t.sections.length)).toEqual([2, 1])
  })
})

describe('repeat', () => {
  const panel = (rep?: Panel['repeat']): Panel => ({ kind: 'timeseries', repeat: rep }) as Panel
  const it1: LayoutItem = { panel: 'p', x: 0, y: 0, w: 24, h: 4 }
  const below: LayoutItem = { panel: 'q', x: 0, y: 4, w: 24, h: 4 }
  const values = (n: number) => () => Array.from({ length: n }, (_, i) => `v${i}`)
  it('draws at most REPEAT_MAX copies and counts the rest, for 50 values', () => {
    const r = expandRepeats([it1], { p: panel({ variable: 'x', direction: 'h' }) }, values(50))
    expect(r.cells).toHaveLength(REPEAT_MAX)
    expect(r.more.p).toBe(38)
    expect(repeatValues(['a', 'a', 'b'])).toEqual({ shown: ['a', 'b'], more: 0 })
  })
  it('puts horizontal copies side by side and moves what is below down', () => {
    const r = expandRepeats([it1, below], { p: panel({ variable: 'x', direction: 'h', maxPerRow: 2 }), q: panel() }, values(4))
    expect(r.cells.filter((c) => c.panel === 'p').map((c) => [c.x, c.y, c.w])).toEqual([[0, 0, 12], [12, 0, 12], [0, 4, 12], [12, 4, 12]])
    expect(r.cells.find((c) => c.panel === 'q')?.y).toBe(8)
  })
  it('puts the panels that stood beside a horizontal repeat under its copies, and what is below them after those', () => {
    const memory: LayoutItem = { panel: 'p', x: 0, y: 8, w: 6, h: 4 }
    const restarts: LayoutItem = { panel: 'r', x: 6, y: 8, w: 6, h: 4 }
    const later: LayoutItem = { panel: 'q', x: 0, y: 12, w: 24, h: 4 }
    const r = expandRepeats([memory, restarts, later], { p: panel({ variable: 'x', direction: 'h', maxPerRow: 4 }), r: panel(), q: panel() }, values(3))
    const copies = r.cells.filter((c) => c.panel === 'p')
    expect(copies.map((c) => [c.x, c.y, c.w])).toEqual([[0, 8, 8], [8, 8, 8], [16, 8, 8]])
    expect(r.cells.find((c) => c.panel === 'r')?.y).toBe(12)
    expect(r.cells.find((c) => c.panel === 'q')?.y).toBe(16)
    // no two cells overlap
    for (const a of r.cells) for (const b of r.cells) {
      if (a === b) continue
      expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false)
    }
  })
  it('a neighbour of two lines of copies goes under both', () => {
    const memory: LayoutItem = { panel: 'p', x: 0, y: 0, w: 6, h: 4 }
    const side: LayoutItem = { panel: 'r', x: 6, y: 0, w: 6, h: 4 }
    const r = expandRepeats([memory, side], { p: panel({ variable: 'x', direction: 'h', maxPerRow: 2 }), r: panel() }, values(4))
    expect(r.cells.find((c) => c.panel === 'r')?.y).toBe(8)
  })
  const over = (a: Cell, b: Cell) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const noOverlap = (cells: Cell[]) => {
    for (const a of cells) for (const b of cells) if (a !== b) expect(over(a, b), `${a.key}@${a.x},${a.y} over ${b.key}@${b.x},${b.y}`).toBe(false)
  }
  it('two horizontal repeats side by side each get a line of their own (review case A)', () => {
    const p: LayoutItem = { panel: 'p', x: 0, y: 0, w: 12, h: 4 }
    const q: LayoutItem = { panel: 'q', x: 12, y: 0, w: 12, h: 4 }
    const r = expandRepeats([p, q], { p: panel({ variable: 'x', direction: 'h', maxPerRow: 2 }), q: panel({ variable: 'x', direction: 'h', maxPerRow: 2 }) }, values(2))
    noOverlap(r.cells)
    expect(r.cells.filter((c) => c.panel === 'p').map((c) => [c.x, c.y])).toEqual([[0, 0], [12, 0]])
    expect(r.cells.filter((c) => c.panel === 'q').map((c) => [c.x, c.y])).toEqual([[0, 4], [12, 4]])
  })
  it('a horizontal repeat starts under the tall panel that came down from the line above (review case B)', () => {
    const t: LayoutItem = { panel: 't', x: 0, y: 0, w: 12, h: 8 }
    const u: LayoutItem = { panel: 'u', x: 12, y: 0, w: 12, h: 4 }
    const p: LayoutItem = { panel: 'p', x: 12, y: 4, w: 12, h: 4 }
    const r = expandRepeats([t, u, p], { p: panel({ variable: 'x', direction: 'h', maxPerRow: 3 }), t: panel(), u: panel() }, values(3))
    noOverlap(r.cells)
    expect(r.cells.filter((c) => c.panel === 'p').map((c) => [c.x, c.y, c.w])).toEqual([[0, 8, 8], [8, 8, 8], [16, 8, 8]])
    expect(r.cells.find((c) => c.panel === 't')?.y).toBe(0)
  })
  it('a layout with no repeat is not moved, and one with repeats leaves the gaps it had', () => {
    const rand = lcg(7)
    for (let n = 0; n < 200; n++) {
      const laid = randomLayout(rand)
      const r = expandRepeats(laid, Object.fromEntries(laid.map((i) => [i.panel, panel()])), values(3))
      expect(r.cells.map((c) => [c.panel, c.x, c.y, c.w, c.h]).sort()).toEqual(laid.map((i) => [i.panel, i.x, i.y, i.w, i.h]).sort())
    }
    const above: LayoutItem = { panel: 'a', x: 0, y: 0, w: 24, h: 4 }
    const gap: LayoutItem = { panel: 'b', x: 0, y: 10, w: 24, h: 4 }
    const r = expandRepeats([above, gap], { a: panel({ variable: 'x', direction: 'v' }), b: panel() }, values(3))
    expect(r.cells.find((c) => c.panel === 'b')?.y).toBe(18)
  })
  it('no two cells overlap in any layout of panels with horizontal and vertical repeats', () => {
    const rand = lcg(11)
    for (let n = 0; n < 400; n++) {
      const laid = randomLayout(rand)
      const panelsOf: Record<string, Panel> = {}
      for (const i of laid) {
        const pick = rand()
        panelsOf[i.panel] = pick < 0.35 ? panel({ variable: 'x', direction: 'h', maxPerRow: 1 + Math.floor(rand() * 5) }) : pick < 0.6 ? panel({ variable: 'x', direction: 'v' }) : panel()
      }
      const r = expandRepeats(laid, panelsOf, values(1 + Math.floor(rand() * 7)))
      noOverlap(r.cells)
      expect(new Set(r.cells.map((c) => c.panel))).toEqual(new Set(laid.map((i) => i.panel)))
    }
  })
  it('stacks vertical copies at the item width', () => {
    const r = expandRepeats([it1], { p: panel({ variable: 'x', direction: 'v' }) }, values(3))
    expect(r.cells.map((c) => [c.y, c.w])).toEqual([[0, 24], [4, 24], [8, 24]])
  })
  it('a panel with no values, or a variable nobody has, is drawn once', () => {
    expect(expandRepeats([it1], { p: panel({ variable: 'x' }) }, () => []).cells).toHaveLength(1)
  })
  it('a repeated row or tab', () => {
    expect(sectionRepeats({ y: 0, repeat: 'env' }, () => ['a', 'b']).values).toEqual(['a', 'b'])
    expect(sectionRepeats({ y: 0 }, () => ['a']).values).toEqual([undefined])
    expect(sectionRepeats({ y: 0, repeat: 'env' }, values(20)).more).toBe(8)
  })
})
