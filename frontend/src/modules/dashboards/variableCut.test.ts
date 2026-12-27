import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import ChoicePicker from './ChoicePicker'
import VariablesBar from './VariablesBar'
import { replaceFilter, suggestRequest, suggestedKeys } from './adhoc'
import { VIRTUAL_FROM, arrowTarget, cutAllNamesFor, cutAllVariables, resolveVariables, scrollTopFor, tickMany, visibleRows, type VariableContext } from './variableState'
import { ALL, interpolateLogQL, interpolateLogsQL, interpolatePromQL, type Scope } from './variables'
import type { Variable } from './model'

// A query variable's options cut by the store are said, All over a cut list is said, a long pick draws only the rows in
// view, a multi pick ticks every listed value at once, and an ad hoc filter's boxes suggest and its chips edit.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const ctx: VariableContext = { fromMs: 0, toMs: 3_600_000, clusters: [], scopeCluster: 'c1', selectedCluster: 'c1', selections: {} }
const pods = Array.from({ length: 200 }, (_, i) => `pod-${i}`)
const podVar = (extra: Partial<Variable> = {}): Variable => ({ name: 'pod', kind: 'query', multi: true, includeAll: true, query: { fn: 'label_values', expr: 'kube_pod_info', label: 'pod' }, ...extra } as Variable)
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

describe('a query variable whose options the store cut', () => {
  it('carries the cut to the variable, with how many values it kept', async () => {
    const [v] = await resolveVariables([podVar()], ctx, async () => ({ values: pods, truncated: true }))
    expect(v.truncated).toBe(true)
    expect(v.cutAt).toBe(200)
    expect(v.allowCustom).toBe(true)
  })

  it('counts the static options the variable adds among the values All stands for', async () => {
    const withStatic = podVar({ ext: { staticOptions: [{ text: 'none', value: 'none' }, { text: 'other', value: 'other' }] } })
    const [v] = await resolveVariables([withStatic], { ...ctx, selections: { pod: [ALL] } }, async () => ({ values: pods, truncated: true }))
    expect(v.options.filter((o) => o.value !== ALL)).toHaveLength(202)
    expect(v.cutAt).toBe(202)
    expect(cutAllVariables([v])).toEqual([{ name: 'pod', count: 202 }])
  })

  it('stays as it was when the store cut nothing', async () => {
    const [v] = await resolveVariables([podVar()], ctx, async () => ({ values: pods, truncated: false }))
    expect(v.truncated).toBeUndefined()
    const [plain] = await resolveVariables([podVar()], ctx, async () => pods)
    expect(plain.truncated).toBeUndefined()
  })

  it('keeps a typed value that the cut list does not name', async () => {
    const [v] = await resolveVariables([podVar({ multi: false })], { ...ctx, selections: { pod: ['pod-900'] } }, async () => ({ values: pods, truncated: true }))
    expect(v.value).toEqual(['pod-900'])
  })

  it('says All covers only the kept values, unless a custom all value covers the rest', async () => {
    const fetch = async () => ({ values: pods, truncated: true })
    const [open] = await resolveVariables([podVar()], { ...ctx, selections: { pod: [ALL] } }, fetch)
    expect(cutAllVariables([open])).toEqual([{ name: 'pod', count: 200 }])
    const [custom] = await resolveVariables([podVar({ allValue: '.*' })], { ...ctx, selections: { pod: [ALL] } }, fetch)
    expect(cutAllVariables([custom])).toEqual([])
    const [one] = await resolveVariables([podVar()], { ...ctx, selections: { pod: ['pod-1'] } }, fetch)
    expect(cutAllVariables([one])).toEqual([])
    const [whole] = await resolveVariables([podVar()], { ...ctx, selections: { pod: [ALL] } }, async () => ({ values: pods, truncated: false }))
    expect(cutAllVariables([whole])).toEqual([])
  })

  it('shows the note on the bar and on the picker', async () => {
    const [v] = await resolveVariables([podVar()], { ...ctx, selections: { pod: [ALL] } }, async () => ({ values: pods, truncated: true }))
    const bar = draw(createElement(VariablesBar, { variables: [v], onChange: () => {} }))
    expect(bar).toContain('All stands for the first 200 values only')
    const ok = await resolveVariables([podVar()], { ...ctx, selections: { pod: [ALL] } }, async () => ({ values: pods, truncated: false }))
    expect(draw(createElement(VariablesBar, { variables: ok, onChange: () => {} }))).not.toContain('All stands for')
  })

  it('hands the picker the count it kept (the closed picker still names its value)', async () => {
    const [v] = await resolveVariables([podVar()], ctx, async () => ({ values: pods, truncated: true }))
    const html = draw(createElement(ChoicePicker, { label: 'pod', options: v.options, value: v.value, multi: true, cutAt: v.cutAt, allowCustom: v.allowCustom, onChange: () => {}, testId: 'p' }))
    expect(html).toContain('aria-label="pod: ')
    expect(v.cutAt).toBe(200)
  })
})

describe('a variable that takes typed values (a cut list)', () => {
  const scopeOf = (free: boolean, value: string[]) => ({
    variables: [{ name: 'dep', kind: 'custom', multi: true, includeAll: true, value, text: value, options: ['api', 'web'], ...(free ? { free: true } : {}) }],
    fromMs: 0, toMs: 1, interval: '', intervalMs: 0,
  }) as Scope
  const languages: Array<[string, string, (e: string, s: Scope) => { text: string }, string]> = [
    ['PromQL', 'up{pod=~"$dep-.*"}', interpolatePromQL, 'up{pod=~"(api|web)-.*"}'],
    ['LogQL', '{pod=~"$dep-.*"}', interpolateLogQL, '{pod=~"api|web-.*"}'],
    ['TraceQL', '{ resource.pod =~ "$dep-.*" }', interpolateLogQL, '{ resource.pod =~ "api|web-.*" }'],
    ['LogsQL', '{pod=~"$dep-.*"}', interpolateLogsQL, '{pod=~"(api|web)-.*"}'],
  ]

  it.each(languages)('sends the same %s query as one that takes none, for several values and for All', (_name, expr, write, several) => {
    for (const value of [['api', 'web'], [ALL]]) {
      const typed = write(expr, scopeOf(true, value)).text
      expect(typed).toBe(write(expr, scopeOf(false, value)).text)
      expect(typed).toBe(several)
    }
  })

  it.each(languages)('writes one value with no brackets in %s', (_name, expr, write) => {
    expect(write(expr, scopeOf(true, ['api'])).text).toBe(write(expr, scopeOf(false, ['api'])).text)
    expect(write(expr, scopeOf(true, ['api'])).text).not.toContain('(api')
  })
})

describe('a multi-value pick', () => {
  it('ticks every listed value at once and takes them off again, with All off while values are ticked', () => {
    expect(tickMany(['a'], ['a', 'b', 'c'], true).sort()).toEqual(['a', 'b', 'c'])
    expect(tickMany([ALL], ['a', 'b'], true).sort()).toEqual(['a', 'b'])
    expect(tickMany(['a', 'z'], ['a', 'b'], false)).toEqual(['z'])
  })
})

describe('a long list', () => {
  it('draws the rows in view and a few more, never the whole list', () => {
    expect(VIRTUAL_FROM).toBeGreaterThan(0)
    const at0 = visibleRows(5000, 0)
    expect(at0.start).toBe(0)
    expect(at0.end).toBeLessThan(40)
    const mid = visibleRows(5000, 28 * 2000)
    expect(mid.start).toBeGreaterThan(1900)
    expect(mid.end - mid.start).toBeLessThan(40)
    expect(visibleRows(5000, 28 * 4999).end).toBe(5000)
    expect(visibleRows(10, 0)).toEqual({ start: 0, end: 10 })
  })

  it('keeps every row of 200 reachable by the arrow keys: the row an arrow goes to is drawn once the list is scrolled to it', () => {
    for (let r = 0; r < 200; r++) {
      for (const down of [true, false]) {
        const to = arrowTarget(r, down, 200)
        const { start, end } = visibleRows(200, scrollTopFor(to, 200))
        expect(to >= start && to < end).toBe(true)
      }
    }
    expect(arrowTarget(199, true, 200)).toBe(0)
    expect(arrowTarget(0, false, 200)).toBe(199)
    // walking down from the first row passes the last ten rows, where the scroll position stops moving
    let row = 0
    for (let i = 0; i < 199; i++) row = arrowTarget(row, true, 200)
    expect(row).toBe(199)
  })

  it('names the panels a cut All reaches', async () => {
    const [v] = await resolveVariables([podVar()], { ...ctx, selections: { pod: [ALL] } }, async () => ({ values: pods, truncated: true }))
    const usage = { pod: ['CPU by pod', 'Memory'] }
    expect(cutAllNamesFor([v], usage, 'Memory')).toEqual(['pod'])
    expect(cutAllNamesFor([v], usage, 'Disk')).toEqual([])
    const many = { pod: Array.from({ length: 8 }, (_, i) => `P${i}`) }
    const bar = draw(createElement(VariablesBar, { variables: [v], onChange: () => {}, usage: many }))
    expect(bar).toContain('Panels: P0, P1, P2, P3, P4 and 3 more')
    expect(draw(createElement(VariablesBar, { variables: [v], onChange: () => {}, usage }))).toContain('Panels: CPU by pod, Memory')
  })
})

describe('the boxes of an ad hoc filter', () => {
  it('reads label names for the key box, and the values of a label only when the key is a plain label name', () => {
    expect(suggestRequest(null)).toEqual({ fn: 'label_names' })
    expect(suggestRequest('pod')).toEqual({ fn: 'label_values', label: 'pod' })
    expect(suggestRequest('pod name')).toBeNull()
    expect(suggestRequest('')).toBeNull()
    expect(suggestedKeys(['pod', 'bad key', 'a.b', '__name__'])).toEqual(['pod', '__name__'])
  })

  it('puts an edited chip back in its own place', () => {
    const f = [{ key: 'a', operator: '=', value: '1' }, { key: 'b', operator: '=', value: '2' }, { key: 'c', operator: '=', value: '3' }]
    expect(replaceFilter(f, f[1], { key: 'b', operator: '!=', value: '9' }).map((x) => `${x.key}${x.operator}${x.value}`)).toEqual(['a=1', 'b!=9', 'c=3'])
    // the chip is named by what it said: with another chip taken off meanwhile it is still the one replaced
    const [, b, c] = f
    expect(replaceFilter([b, c], b, { key: 'b', operator: '=', value: '9' }).map((x) => x.value)).toEqual(['9', '3'])
    expect(replaceFilter([b, c], c, { key: 'c', operator: '=', value: '9' }).map((x) => x.value)).toEqual(['2', '9'])
    // a chip that is gone is added, not put over another
    expect(replaceFilter([c], b, { key: 'b', operator: '=', value: '9' }).map((x) => x.value)).toEqual(['3', '9'])
  })

  it('offers to edit each chip and to save an edited one', async () => {
    const [v] = await resolveVariables([{ name: 'f', kind: 'adhoc' } as Variable], { ...ctx, selections: { f: ['pod|=|web'] } }, async () => [])
    const html = draw(createElement(VariablesBar, { variables: [v], onChange: () => {}, suggest: async () => ({ values: [] }) }))
    expect(html).toContain('Edit filter pod = web')
    expect(html).toContain('role="combobox"')
  })
})
