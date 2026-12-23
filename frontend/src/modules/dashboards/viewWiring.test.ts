import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { ADHOC_MAX, checkFilter, formatUrlFilter, injectPromQL, layerFilters, parseUrlFilters, sendable } from './adhoc'
import { PROBE_MAX, probesOn } from './dataProbe'
import { GROUP_NAMES_MAX, groupNamesOf } from './edit/draft'
import type { LayoutItem, Panel } from './model'
import type { Section } from './layout'
import { panelView } from './queries'
import {
  blocksOf, chosenTab, CONDITION_VALUE_MAX, conditionHolds, copyName, drawnCells, drawnSections, OPEN_SECTION_VARIABLES, readPanels, REGEX_BOUND_MAX, REGEX_BOUNDED_MAX, REGEX_UNBOUNDED_MAX, regexTooCostly, REPEAT_MAX,
  rowVerdictOf, sectionRepeats, sectionsToRead, tabVerdictOf, type Verdict,
} from './structure'

// What the view draws is decided by these functions; a view that draws a hidden panel, every tab, no copies or a
// panel view that ignores the filters fails here. (REVIEW-S7 K6)

const row = (title: string, index: number, over: Partial<Section['row'] & object> = {}): Section => ({ row: { title, y: index, ...over }, index, items: [{ panel: `p${index}`, x: 0, y: index, w: 24, h: 4 }], top: index })
const verdictOf = (hidden: string[]) => (s: Section): Verdict => (hidden.includes(s.row?.title ?? '') ? 'hide' : 'show')
const panel = (extra: Partial<Panel> = {}): Panel => ({ kind: 'timeseries', ...extra }) as Panel
const item = (name: string, y = 0): LayoutItem => ({ panel: name, x: 0, y, w: 24, h: 4 })

describe('the sections the view draws', () => {
  const sections = [row('A', 0, { tab: true }), row('inner', 1), row('B', 2, { tab: true }), row('last', 3, { tab: true })]
  const names = (picked: Record<string, number>, hidden: string[] = [], folded: Record<number, boolean> = {}) =>
    drawnSections(blocksOf(sections), picked, verdictOf(hidden), folded).map((s) => s.row?.title)

  it('draws the chosen tab and what is under it, not the other tabs', () => {
    expect(names({})).toEqual(['A', 'inner'])
    expect(names({ 'tabs-0': 1 })).toEqual(['B'])
    expect(names({ 'tabs-0': 2 })).toEqual(['last'])
  })
  it('leaves out a tab a rule hides, and the chosen one counts among the shown', () => {
    expect(names({}, ['A'])).toEqual(['B'])
    expect(names({ 'tabs-0': 1 }, ['A'])).toEqual(['last'])
  })
  it('leaves out a section a rule hides and a row that is folded', () => {
    expect(names({}, ['inner'])).toEqual(['A'])
    expect(names({}, [], { 1: true })).toEqual(['A'])
  })
  it('keeps the chosen tab inside the shown ones', () => {
    const bar = blocksOf(sections)[0] as Extract<ReturnType<typeof blocksOf>[number], { kind: 'tabs' }>
    expect(chosenTab(bar, () => 'show', 9).at).toBe(2)
    expect(chosenTab(bar, () => 'hide', 0).tab).toBeUndefined()
  })
})

describe('the cells the view draws', () => {
  const values = (n: number) => () => Array.from({ length: n }, (_, i) => `v${i}`)
  const panels = { a: panel({ repeat: { variable: 'x', direction: 'h' } }), b: panel(), c: panel({ show: { conditions: [] } }) }
  it('leaves out a panel a rule hides', () => {
    const r = drawnCells([item('a'), item('b', 4), item('c', 8)], panels, (p) => (p === 'c' ? 'hide' : 'show'), values(1))
    expect(r.cells.map((c) => c.panel)).toEqual(['a', 'b'])
  })
  it('makes one copy for each value of a repeated panel, at most REPEAT_MAX', () => {
    const r = drawnCells([item('a')], panels, () => 'show', values(50))
    expect(r.cells).toHaveLength(REPEAT_MAX)
    expect(REPEAT_MAX).toBe(12)
    expect(r.more.a).toBe(50 - REPEAT_MAX)
  })
  it('gives a panel in a repeated row the row value; a panel repeating on the same variable makes one copy', () => {
    const r = drawnCells([item('a'), item('b', 4)], panels, () => 'show', values(5), { variable: 'x', value: 'v3' })
    expect(r.cells.map((c) => [c.panel, c.overs])).toEqual([['a', [{ variable: 'x', value: 'v3' }]], ['b', [{ variable: 'x', value: 'v3' }]]])
  })
  it('combines the row value and the panel value when they repeat on different variables', () => {
    const own = { a: panel({ repeat: { variable: 'y', direction: 'h' } }) }
    const r = drawnCells([item('a')], own, () => 'show', (v) => (v === 'y' ? ['p', 'q'] : []), { variable: 'x', value: 'v1' })
    expect(r.cells.map((c) => c.overs.map((o) => `${o.variable}=${o.value}`))).toEqual([['x=v1', 'y=p'], ['x=v1', 'y=q']])
    expect(new Set(r.cells.map((c) => copyName(c.panel, c.overs))).size).toBe(2)
  })
})

describe('nested repeats (deep review S7)', () => {
  it('draws at most 12 rows of 12 copies for a repeated row of a repeated panel, 50 values each', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`)
    const own = { a: panel({ repeat: { variable: 'y', direction: 'h' } }) }
    const rows = sectionRepeats({ title: 'r', y: 0, repeat: 'x' }, () => many(50)).values
    expect(rows).toHaveLength(REPEAT_MAX)
    const cells = rows.flatMap((value) => drawnCells([item('a')], own, () => 'show', () => many(50), { variable: 'x', value: value as string }).cells)
    expect(cells).toHaveLength(144)
    expect(new Set(cells.map((c) => copyName(c.panel, c.overs))).size).toBe(144)
  })
})

describe('what the bar, the section variables and the edit boxes read agree (K7)', () => {
  const sections = [row('T0', 0, { tab: true, variables: [{ name: 'a', kind: 'custom' }] as never }), row('T1', 1, { tab: true, variables: [{ name: 'x', kind: 'custom' }] as never })]
  const hideT0 = (_rule: unknown, id: string): Verdict => (id === 'row:0' ? 'hide' : 'show')
  const bar = blocksOf(sections)[0] as Extract<ReturnType<typeof blocksOf>[number], { kind: 'tabs' }>
  it('reads the variables of the tab the bar draws when a data rule hides the first tab', () => {
    const rowVerdict = rowVerdictOf(hideT0)
    expect(chosenTab(bar, tabVerdictOf(rowVerdict), undefined).tab?.row.title).toBe('T1')
    expect(sectionsToRead(blocksOf(sections), {}, rowVerdict, {}).map((s) => s.row?.title)).toEqual(['T1'])
    expect(sectionsToRead(blocksOf(sections), {}, rowVerdictOf(() => 'show'), {}).map((s) => s.row?.title)).toEqual(['T0'])
  })
  it('reads the panels of the drawn tab only, and none a rule of their own hides', () => {
    const read = readPanels(blocksOf(sections), {}, rowVerdictOf(hideT0), (p) => (p === 'p1' ? 'hide' : 'show'))
    expect([...read]).toEqual([])
    expect([...readPanels(blocksOf(sections), {}, rowVerdictOf(hideT0), () => 'show')]).toEqual(['p1'])
  })
})

describe('the limits the screen holds (G12)', () => {
  it('has the numbers the documents say', () => {
    expect(PROBE_MAX).toBe(12)
    expect(OPEN_SECTION_VARIABLES).toBe(12)
    expect(GROUP_NAMES_MAX).toBe(50)
    expect(REGEX_BOUND_MAX).toBe(100)
    expect(REGEX_BOUNDED_MAX).toBe(3)
  })
  it('lists at most 50 label names for a Group by variable', () => {
    const names = ['__name__', 'bad-name', ...Array.from({ length: 80 }, (_, i) => `l${i}`)]
    const got = groupNamesOf(names)
    expect(got).toHaveLength(50)
    expect(got).not.toContain('__name__')
  })
  it('reads data conditions only when ready, shown and not editing', () => {
    expect([probesOn(true, false, true), probesOn(true, true, true), probesOn(false, false, true), probesOn(true, false, false)]).toEqual([true, false, false, false])
  })
  it('tells the chat the key and operator of a filter, never its value', () => {
    expect(layerFilters([{ key: 'job', operator: '=', value: 'secret' }])).toEqual([{ key: 'job', operator: '=' }])
  })
  it('refuses nested and alternating quantified groups at any depth', () => {
    for (const src of ['(a+)+', '((a+))+', '(a|a)+', '(x(a+)y)*', '((a)+)+', '(a?a)+', '[]|(a+)+$]', '.*.*.*.*.*.*']) expect(regexTooCostly(src), src).toBe(true)
    for (const src of ['pod-.*', '(a|b)', '(ab)+', '(?:ab)+', '(api|web)-.*', '.*.*.*', '\\(a+\\)+', '[(a+]+', '[^]a]+']) expect(regexTooCostly(src), src).toBe(false)
  })
  it('does not run a show rule pattern on a value longer than CONDITION_VALUE_MAX', () => {
    const rule = (value: string[]) => conditionHolds({ kind: 'variable', variable: 'v', operator: 'matches', value: '.*x' }, { variables: [{ name: 'v', value, options: value }], rangeMs: null }, undefined)
    expect(rule(['ax'])).toBe(true)
    expect(rule(['a'.repeat(CONDITION_VALUE_MAX + 1)])).toBeUndefined()
    expect(CONDITION_VALUE_MAX).toBe(128)
    expect(REGEX_UNBOUNDED_MAX).toBe(3)
  })
})

// The view page is not rendered here (it needs the router, the query client and the stores), so its connection to these
// functions is held by its text: a view that goes back to its own judgement, or sends what the functions leave out, fails.
describe('the view uses the shared functions (G18)', () => {
  const page = readFileSync(join(__dirname, 'DashboardViewPage.tsx'), 'utf8')
  it.each([
    ['the data conditions read through probesOn', /useDataProbes\(probePlan, probesOn\(ready, editing, shown\)\)/],
    ['the chat is told the filters through layerFilters', /filters: layerFilters\(ok\)/],
    ['the section variables are those of sectionsToRead on the data verdict', /sectionsToRead\(blocksOf\(sections\), tabAt, rowVerdict, folded\)/],
    ['the row verdict is made from the one verdict', /rowVerdictOf\(verdict\)/],
    ['the tab bar is the chosen tab on the tab verdict', /chosenTab\(b, tabVerdict, tabAt\[b\.key\]\)/],
    ['the chat is told the tabs on the same verdict', /chosenTab\(b, tabVerdict, tabAt\[b\.key\]\)[\s\S]*shown\.forEach/],
    ['the edit boxes read what readPanels says', /readPanels\(blocksOf\(sections\), tabAt, rowVerdict,/],
  ])('%s', (_name, pattern) => {
    expect(page).toMatch(pattern)
  })
  it('keeps no judgement of a row without data', () => {
    expect(page).not.toMatch(/showVerdict\(s\.row\?\.show, showInput\)/)
  })
})

describe('the panel view follows the filters', () => {
  const p = panel({ queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Partial<Panel>)
  const ctx = (adhoc: Array<{ key: string; operator: string; value: string }>) => ({ cluster: 'c', range: 'now-1h|now', scope: { variables: [], fromMs: 0, toMs: 1, interval: '15s', intervalMs: 15000 }, adhoc })
  it('is another view for another filter', () => {
    expect(panelView(p, ctx([]))).not.toBe(panelView(p, ctx([{ key: 'job', operator: '=', value: 'a' }])))
    expect(panelView(p, ctx([{ key: 'job', operator: '=', value: 'a' }]))).not.toBe(panelView(p, ctx([{ key: 'job', operator: '=', value: 'b' }])))
  })
})

describe('the ad hoc limits', () => {
  it('sends at most 8 filters', () => {
    expect(ADHOC_MAX).toBe(8)
    const many = Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, operator: '=', value: 'v' }))
    expect(sendable(many).ok).toHaveLength(8)
    expect(sendable(many).cut).toBe(12)
  })
  it('refuses a regular expression with a large repeat, and only that (Prometheus runs RE2, which has no blow-up from nesting)', () => {
    expect(checkFilter({ key: 'a', operator: '=~', value: '(x+)+' })).toBeNull()
    expect(checkFilter({ key: 'a', operator: '=~', value: '(foo|bar)+' })).toBeNull()
    expect(checkFilter({ key: 'a', operator: '=~', value: '(\\d+\\.){3}\\d+' })).toBeNull()
    expect(checkFilter({ key: 'a', operator: '!~', value: 'a{1,900}' })).toBe('regex')
    expect(checkFilter({ key: 'a', operator: '=~', value: 'pod-.*' })).toBeNull()
    expect(checkFilter({ key: 'a', operator: '=', value: '(x+)+' })).toBeNull()
  })
})

describe('what a query injection leaves alone (K1)', () => {
  const f = [{ key: 'job', operator: '=', value: 'a' }]
  it('touches selectors only', () => {
    expect(injectPromQL('rate(up[$__interval_ms])', f).expr).toBe('rate(up{job="a"}[$__interval_ms])')
    expect(injectPromQL('up[$__range_s]', f).expr).toBe('up{job="a"}[$__range_s]')
    expect(injectPromQL('sum by (x) (up) / ${total}', f).expr).toBe('sum by (x) (up{job="a"}) / ${total}')
    expect(injectPromQL('foo {a="b"}', f).expr).toBe('foo {a="b",job="a"}')
    expect(injectPromQL('up > NaN', f).expr).toBe('up{job="a"} > NaN')
    expect(injectPromQL('up > Inf', f).expr).toBe('up{job="a"} > Inf')
    expect(injectPromQL('rate(up[5m] anchored)', f).expr).toBe('rate(up{job="a"}[5m] anchored)')
  })
})

describe('the address form (G8)', () => {
  it('reads a comma in a value as part of it, and a many-values operator as one filter of several values', () => {
    const [one] = parseUrlFilters(['pod|=|abc,abc-label'])
    expect(one.value).toBe('abc,abc-label')
    expect(parseUrlFilters([formatUrlFilter(one)])).toEqual([one])
    // Grafana's one-of operators are sent now (adhoc.ts): up to 20 values, each checked like a single value
    expect(checkFilter({ key: 'pod', operator: '=|', value: 'abc', values: ['abc', 'abc-label'] })).toBeNull()
    expect(checkFilter({ key: 'pod', operator: '!=|', value: 'a' })).toBeNull()
    expect(checkFilter({ key: 'pod', operator: '=|', value: 'a', values: [] })).toBeNull()
    expect(checkFilter({ key: 'pod', operator: '==', value: 'a' })).toBe('operator')
  })
})
