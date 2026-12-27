import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import { ADHOC_MAX, adhocFor, filterState, formatUrlFilter, injectFilters, layerFilters, parseUrlFilters, sendable, setFilter, type AdhocFilter } from '../adhoc'
import type { Panel, Variable } from '../model'
import type { ResolvedVariable } from '../variableState'
import { adhocTargets } from '../viewScope'
import { VALUE_KINDS } from './valueKinds'
import { FILTER_KINDS, NO_FILTER_KINDS, filterEntriesOf, filterLabelsOf, variableEntriesOf, variableTargetsOf } from './valueFilters'
import { itemCount, soleItem, valueItemsOf } from './valueItems'

const eq = (key: string, value: string): AdhocFilter => ({ key, operator: '=', value })
const ne = (key: string, value: string): AdhocFilter => ({ key, operator: '!=', value })
const labels = { pod: 'web-1', namespace: 'apps', __name__: 'up', empty: '' }

describe('the filters a row offers', () => {
  it('makes one filter and one exclusion for each label, none for a __ label or an empty value', () => {
    expect(filterLabelsOf(labels)).toEqual(['namespace', 'pod'])
    const entries = filterEntriesOf(labels, { current: [], change: vi.fn() })
    expect(entries.map((e) => `${e.key}${e.operator}${e.value}`)).toEqual(['namespace=apps', 'namespace!=apps', 'pod=web-1', 'pod!=web-1'])
    expect(entries.every((e) => !e.pressed && !e.why)).toBe(true)
  })

  it('shows a filter in effect as pressed and turns it off when chosen, and the others on', () => {
    const change = vi.fn()
    const entries = filterEntriesOf(labels, { current: [eq('pod', 'web-1')], change })
    const on = entries.find((e) => e.key === 'pod' && e.operator === '=')!
    const other = entries.find((e) => e.key === 'pod' && e.operator === '!=')!
    expect(on.pressed).toBe(true)
    expect(other.pressed).toBe(false)
    on.run()
    other.run()
    expect(change).toHaveBeenNthCalledWith(1, eq('pod', 'web-1'), false)
    expect(change).toHaveBeenNthCalledWith(2, ne('pod', 'web-1'), true)
  })

  it('says why a filter cannot be turned on: a name that is no label name, a long value, a full set', () => {
    const bad = filterEntriesOf({ 'a-b': 'x', long: 'x'.repeat(300) }, { current: [], change: vi.fn() })
    expect(bad.map((e) => e.why)).toEqual(['key', 'key', 'long', 'long'])
    const full = Array.from({ length: ADHOC_MAX }, (_, i) => eq(`k${i}`, 'v'))
    expect(filterState(full, eq('pod', 'web-1'), [])).toEqual({ on: false, why: 'full' })
    expect(filterState(full, full[0], [])).toEqual({ on: true })
    expect(filterEntriesOf({ pod: 'a' }, { current: full, change: vi.fn() }).every((e) => e.why === 'full')).toBe(true)
  })
})

describe('the one function that adds and takes off a filter', () => {
  it('adds, takes off, and replaces the opposite of the same label and value', () => {
    expect(setFilter([], eq('pod', 'a'), true, [])).toEqual([eq('pod', 'a')])
    expect(setFilter([eq('pod', 'a')], eq('pod', 'a'), true, [])).toEqual([eq('pod', 'a')])
    expect(setFilter([eq('pod', 'a'), eq('ns', 'b')], eq('pod', 'a'), false, [])).toEqual([eq('ns', 'b')])
    expect(setFilter([eq('pod', 'a'), eq('ns', 'b')], ne('pod', 'a'), true, [])).toEqual([eq('ns', 'b'), ne('pod', 'a')])
    expect(setFilter([eq('pod', 'a')], eq('pod', 'b'), true, [])).toEqual([eq('pod', 'a'), eq('pod', 'b')])
  })

  it('refuses a filter the checks or the cap refuse, and still lets one be taken off', () => {
    expect(setFilter([], eq('a-b', 'x'), true, [])).toBeNull()
    const full = Array.from({ length: ADHOC_MAX }, (_, i) => eq(`k${i}`, 'v'))
    expect(setFilter(full, eq('pod', 'a'), true, [])).toBeNull()
    expect(setFilter(full, ne('k0', 'v'), true, [])).toHaveLength(ADHOC_MAX)
    expect(setFilter(full, full[0], false, [])).toHaveLength(ADHOC_MAX - 1)
  })

  it('writes the address form a hand-added filter has, with a pipe in a value kept', () => {
    const f = eq('pod', 'a|b,c')
    expect(formatUrlFilter(f)).toBe('pod|=|a__gfp__b__gfc__c')
    expect(parseUrlFilters([formatUrlFilter(f), formatUrlFilter(ne('ns', 'x'))])).toEqual([f, ne('ns', 'x')])
  })

  it('tells the chat the key and operator of a filter, never its value', () => {
    const turned = setFilter([], eq('pod', 'secret-value'), true, []) as AdhocFilter[]
    expect(JSON.stringify(layerFilters(sendable(turned).ok))).not.toContain('secret-value')
  })
})

describe('the variables a label can pick', () => {
  const defs: Variable[] = [
    { name: 'ns', kind: 'query', query: { fn: 'label_values', expr: 'up', label: 'namespace' }, current: { value: 'kube-system', text: 'kube-system' } },
    { name: 'pod', kind: 'custom' },
    { name: 'f', kind: 'adhoc' },
  ]
  const opt = (v: string) => ({ text: v, value: v })
  const resolved = (over: Partial<ResolvedVariable>): ResolvedVariable => ({ name: 'x', label: 'x', kind: 'query', hide: 0, multi: false, includeAll: false, options: [], value: [], text: [], ...over })
  const vars = [
    resolved({ name: 'ns', options: [opt('apps'), opt('kube-system')], value: ['apps'] }),
    resolved({ name: 'pod', kind: 'custom', options: [opt('web-1'), opt('web-2')], value: ['web-2'], includeAll: true }),
    resolved({ name: 'f', kind: 'adhoc' }),
  ]

  it('is about the label_values label or the variable name, adhoc variables left out, and Unset goes back to the saved value, else All, else the first', () => {
    const targets = variableTargetsOf(defs, vars)
    expect(targets.map((t) => [t.name, t.label, t.fallback])).toEqual([['ns', 'namespace', ['kube-system']], ['pod', 'pod', ['$__all']]])
  })

  it('offers Set for a value among the options and Unset when it is the only one picked', () => {
    const choose = vi.fn()
    const targets = variableTargetsOf(defs, vars)
    const set = variableEntriesOf({ namespace: 'apps', pod: 'web-1' }, targets, choose)
    expect(set.map((e) => [e.variable, e.unset])).toEqual([['ns', true], ['pod', false]])
    set[0].run()
    set[1].run()
    expect(choose).toHaveBeenNthCalledWith(1, 'ns', ['kube-system'])
    expect(choose).toHaveBeenNthCalledWith(2, 'pod', ['web-1'])
    expect(variableEntriesOf({ namespace: 'gone' }, targets, choose)).toEqual([])
    expect(variableEntriesOf({ pod: 'web-2' }, targets, choose).map((e) => e.unset)).toEqual([true])
    expect(variableEntriesOf({ namespace: 'kube-system' }, targets, choose).map((e) => [e.unset, e.value])).toEqual([[false, 'kube-system']])
  })
})

describe('the items of a value with filters', () => {
  const access = { modules: { known: true, names: ['dashboards'] }, has: () => true, grant: () => null }
  const row = { valueText: '3', valueRaw: '3', valueNumeric: '3', fieldName: 'm', labels, seriesName: 'm' }
  const base = { row, labels, write: (s: string) => s, cluster: 'c', sameCluster: true, access }

  it('lists none where the view gave no filter environment, and counts them where it did', () => {
    expect(itemCount(valueItemsOf({ ...base, labels: { job: 'x' } }))).toBe(0)
    const items = valueItemsOf({ ...base, labels: { job: 'x' }, filter: { current: [], change: vi.fn() } })
    expect(items.filters).toHaveLength(2)
    expect(itemCount(items)).toBe(2)
    expect(soleItem(items)).toBeNull()
  })

  it('reads nothing to make them: the entries only call the function they were given', () => {
    const change = vi.fn()
    const items = valueItemsOf({ ...base, labels: { job: 'x' }, filter: { current: [], change } })
    expect(change).not.toHaveBeenCalled()
    items.filters?.[0].run()
    expect(change).toHaveBeenCalledTimes(1)
    const src = readFileSync(new URL('./valueFilters.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/fetch|axios|Api\b|useQuery/)
  })
})

describe('which panels read again when a filter is turned on', () => {
  const reaching = { kind: 'timeseries', queries: [{ store: 'prometheus' }] }
  const panels = {
    a: reaching,
    b: { ...reaching, queries: [{ store: 'loki' }] },
    left: { ...reaching, ext: { 'adhoc.exclude': true } },
    off: reaching,
    tempo: { kind: 'timeseries', queries: [{ store: 'tempo' }] },
  } as unknown as Record<'a' | 'b' | 'left' | 'off' | 'tempo', Panel>
  const viewerOff: Record<string, boolean> = { off: true }
  // what a panel sends: its first query as the store takes it (the filters written into a Prometheus or Loki one only)
  const readOf = (name: keyof typeof panels, filters: AdhocFilter[]) => injectFilters(panels[name].queries?.[0].store ?? 'prometheus', '{app="x"} up', adhocFor(panels[name], filters, !!viewerOff[name]))

  it('exactly the panels the filter reaches change their read, once, and the others keep it', () => {
    const before: AdhocFilter[] = []
    const after = setFilter(before, eq('pod', 'a'), true, []) as AdhocFilter[]
    const changed = (Object.keys(panels) as Array<keyof typeof panels>).filter((n) => readOf(n, before) !== readOf(n, after))
    expect(changed.sort()).toEqual(['a', 'b'])
    expect(adhocTargets(panels, viewerOff).sort()).toEqual(['a', 'b'])
  })
})

describe('base filters and hidden variables', () => {
  it('shows a base filter as on with its reason and does nothing when chosen', () => {
    const change = vi.fn()
    const entries = filterEntriesOf({ job: 'api' }, { current: [eq('job', 'api')], base: [eq('job', 'api')], change })
    const base = entries.find((e) => e.operator === '=')!
    expect([base.pressed, base.why]).toEqual([true, 'base'])
    base.run()
    expect(change).not.toHaveBeenCalled()
    expect(entries.find((e) => e.operator === '!=')!.pressed).toBe(false)
  })

  it('refuses the opposite of a base filter with the base reason, and does nothing when chosen', () => {
    const change = vi.fn()
    const entries = filterEntriesOf({ job: 'api' }, { current: [eq('job', 'api')], base: [eq('job', 'api')], change })
    const opposite = entries.find((e) => e.operator === '!=')!
    expect([opposite.pressed, opposite.why]).toEqual([false, 'base'])
    opposite.run()
    expect(change).not.toHaveBeenCalled()
    const other = filterEntriesOf({ job: 'web' }, { current: [eq('job', 'api')], base: [eq('job', 'api')], change })
    expect(other.every((e) => !e.why)).toBe(true)
    expect(setFilter([], ne('job', 'api'), true, [eq('job', 'api')])).toBeNull()
    expect(setFilter([], ne('job', 'web'), true, [eq('job', 'api')])).toEqual([ne('job', 'web')])
  })

  it('counts the base filters in the most a dashboard sends', () => {
    const given = Array.from({ length: ADHOC_MAX - 1 }, (_, i) => eq(`k${i}`, 'v'))
    const base = [eq('job', 'api')]
    expect(setFilter(given, eq('pod', 'a'), true, [])).toHaveLength(ADHOC_MAX)
    expect(setFilter(given, eq('pod', 'a'), true, base)).toBeNull()
    expect(filterState(given, eq('pod', 'a'), base)).toEqual({ on: false, why: 'full' })
    expect(filterState([...base, ...given], eq('pod', 'a'), base)).toEqual({ on: false, why: 'full' })
    expect(filterState([...base, ...given], base[0], base)).toEqual({ on: true })
  })

  it('writes an ad hoc variable back without its base filters', () => {
    const source = readFileSync(new URL('../variableState.ts', import.meta.url), 'utf8')
    expect(source).toMatch(/hide: base\.hide, filters, given,/)
    const bar = readFileSync(new URL('../VariablesBar.tsx', import.meta.url), 'utf8')
    expect(bar).toMatch(/const filters = variable\.given \?\? variable\.filters/)
  })

  it('offers no Set or Unset for a hidden variable', () => {
    const hidden = { name: 'job', label: 'job', kind: 'custom', hide: 2, multi: false, includeAll: false, options: [{ text: 'a', value: 'a' }], value: ['b'], text: ['b'] } as ResolvedVariable
    expect(variableTargetsOf([], [hidden])).toEqual([])
    expect(variableTargetsOf([], [{ ...hidden, hide: 0 }])).toHaveLength(1)
  })
})

describe('the kinds of the value menu', () => {
  it('has every filter kind among the value-menu kinds, and every value-menu kind either offers filters or says why not', () => {
    for (const k of FILTER_KINDS) expect(VALUE_KINDS).toContain(k)
    for (const k of Object.keys(NO_FILTER_KINDS)) expect(VALUE_KINDS).toContain(k)
    for (const k of VALUE_KINDS) expect([FILTER_KINDS.includes(k), k in NO_FILTER_KINDS].filter(Boolean)).toHaveLength(1)
    for (const why of Object.values(NO_FILTER_KINDS)) expect(why.length).toBeGreaterThan(5)
  })
})

describe('the wiring', () => {
  const dir = new URL('../', import.meta.url)
  const page = readFileSync(new URL('DashboardViewPage.tsx', dir), 'utf8')
  const menu = readFileSync(new URL('panels/ValueMenu.tsx', dir), 'utf8')
  const adhoc = readFileSync(new URL('adhoc.ts', dir), 'utf8')

  it('keeps the viewer filters in the address only and changes filters through setFilter alone', () => {
    expect(page).toMatch(/params\.getAll\(VIEWER_FILTER_PARAM\)/)
    expect(page).toMatch(/setFilter\(givenOf\(adhocVariable\)/)
    expect(page).toMatch(/setFilter\(viewerFilters/)
    expect(page).not.toMatch(/dashboardsApi\.(update|create)\([^)]*viewerFilters/)
    expect(adhoc.match(/export function setFilter/g)).toHaveLength(1)
  })

  it('gives the menu its filters only for the filter kinds, off while edited or enlarged, and follows the panel\'s own ad hoc switch', () => {
    expect(FILTER_KINDS).not.toContain('stat')
    expect(FILTER_KINDS).not.toContain('gauge')
    expect(FILTER_KINDS).not.toContain('bargauge')
    expect(page).toMatch(/!editing && !large && FILTER_KINDS\.includes[^\n]*\n?[^\n]*adhocReaches\(spec\.panels\[name\]\) && !adhocExcluded\(spec\.panels\[name\]\) && !adhocOff\[name\]/)
  })

  it('draws a pressed filter as a checkbox item and a refused one as aria-disabled with its reason shown', () => {
    expect(menu).toMatch(/<MenuItem [^\n]*checked=\{!!f\.pressed\} disabled=\{!!why\}/)
    expect(menu).toMatch(/data-testid="value-menu-why"/)
  })
})

describe('what the screen says of a variable\'s list', () => {
  const of = (name: string, more: Partial<ResolvedVariable>) => ({ name, label: name, kind: 'query', hide: 0, multi: false, includeAll: false, options: [{ text: 'a', value: 'a' }], value: ['a'], text: ['a'], ...more }) as ResolvedVariable

  it('says several values may be picked, the list is a part, or it was not read', () => {
    const [several, cut, unread] = variableTargetsOf([], [of('m', { multi: true }), of('c', { truncated: true }), of('u', { error: 'no' })])
    expect([several.multi, several.cut, several.unread]).toEqual([true, undefined, undefined])
    expect([cut.multi, cut.cut, cut.unread]).toEqual([undefined, true, undefined])
    expect([unread.cut, unread.unread]).toEqual([undefined, true])
  })
})
