import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../../strings'
import { annotationStartOf } from '../../annotations'
import type { Override, Panel } from '../../model'
import type { Frame } from '../../queries'
import { fieldFor, matches } from '../../panels/common'
import { hiddenFrom, stackPlanOf } from '../../panels/seriesDraw'
import { columnConfigOf } from '../../panels/table'
import { applyPanelForm, applySettings, blankDashboard, panelForm, panelFormProblems, settingsForm, type MappingRow, type PanelForm } from '../draft'
import { overrideProblems, overridesOf, overrideRows, blankOverride, type OverrideRow } from '../overrides'
import OverridesEditor from './OverridesEditor'
import { blank } from './leditKit'

// L, overrides and the dashboard's annotation layers: a row of the overrides editor is changed, written where the panels read an
// override (common.ts fieldFor, matches; seriesDraw.ts; table.ts) and read by them.

const frame = (name: string, values: number[]): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i), values }) as Frame
const rowOf = (o: Override): OverrideRow => overrideRows([o])[0]
const written = (rows: OverrideRow[]): Override[] => overridesOf(undefined, rows) as Override[]
const withOverrides = (kind: string, overrides: Override[]): Panel => ({ ...blank(kind), overrides })

let i18n: typeof i18next
beforeAll(async () => {
  i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const pane = (kind: string, overrides: Override[]) => {
  const form: PanelForm = panelForm(withOverrides(kind, overrides))
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(OverridesEditor, { form, update: () => undefined, problem: () => undefined })))
}

describe('override matchers: by names and by value', () => {
  const names: Override = { matcher: { kind: 'byNames', value: { mode: 'include', names: ['a', 'b'], prefix: 'keep' } }, set: { unit: 's' } }

  it('reads the names one to a line and the mode, and writes nothing back for a row that did not change', () => {
    expect(rowOf(names)).toMatchObject({ kind: 'byNames', value: 'a\nb', mode: 'include' })
    expect(overridesOf([names], overrideRows([names]))).toEqual([names])
    expect(overrideRows([names])[0].base).toBe(names)
  })

  it('writes the names as a list and the mode, keeping the other keys of the matcher, and the series it picks are the ones the panels read', () => {
    const row = { ...rowOf(names), value: 'b\nc', mode: 'exclude' as const }
    const out = written([row])[0]
    expect(out.matcher).toEqual({ kind: 'byNames', value: { mode: 'exclude', names: ['b', 'c'], prefix: 'keep' } })
    // an exclude matcher picks the series that are not named
    expect(matches(out.matcher, frame('b', [1]), 'b')).toBe(false)
    expect(matches(out.matcher, frame('a', [1]), 'a')).toBe(true)
    expect(matches(written([{ ...blankOverride(), kind: 'byNames', value: 'a\nb' }])[0].matcher, frame('b', [1]), 'b')).toBe(true)
    expect(written([{ ...blankOverride(), kind: 'byNames', value: 'a\nb' }])[0].matcher).toEqual({ kind: 'byNames', value: { mode: 'include', names: ['a', 'b'] } })
  })

  it('writes a series name that holds a comma as one name, and an untouched by-value row comes back as it was', () => {
    const comma = 'up{instance="a:9100", job="node"}'
    expect(written([{ ...blankOverride(), kind: 'byNames', value: comma }])[0].matcher.value).toEqual({ mode: 'include', names: [comma] })
    const byValue: Override = { matcher: { kind: 'byValue', value: { reducer: 'max', op: 'gt', value: 3 } }, set: { unit: 's' } }
    expect(overridesOf([byValue], overrideRows([byValue]))).toEqual([byValue])
    expect(overrideRows([byValue])[0].base).toBe(byValue)
  })

  it('writes a value matcher with its calculation, comparison and number, and the panels match the series by it', () => {
    const row = { ...blankOverride(), kind: 'byValue', value: '10', reducer: 'max', op: 'gte' }
    const out = written([row])[0]
    expect(out.matcher).toEqual({ kind: 'byValue', value: { reducer: 'max', op: 'gte', value: 10 } })
    expect(matches(out.matcher, frame('x', [1, 10]), 'x')).toBe(true)
    expect(matches(out.matcher, frame('x', [1, 9]), 'x')).toBe(false)
    expect(rowOf(out)).toMatchObject({ kind: 'byValue', value: '10', reducer: 'max', op: 'gte' })
    // a row changed to another matcher drops the object of the old one
    expect(written([{ ...rowOf(out), kind: 'byName', value: 'x' }])[0].matcher).toEqual({ kind: 'byName', value: 'x' })
  })

  it('judges the names and the number', () => {
    const rows = [{ ...blankOverride(), kind: 'byNames', value: '' }, { ...blankOverride(), kind: 'byValue', value: 'x' }, { ...blankOverride(), kind: 'byValue', value: '3' }]
    expect(overrideProblems(rows)).toEqual([{ field: 'overrides.0.value', code: 'required' }, { field: 'overrides.1.value', code: 'number' }])
    const form = { ...panelForm(blank('timeseries')), overrides: [rowOf(names)] }
    expect(panelFormProblems(form, panelForm(blank('timeseries')))).toEqual([])
  })
})

describe('override properties: hide from, transform, links and mappings', () => {
  const base = (set: Record<string, unknown>): Override => ({ matcher: { kind: 'byName', value: 'a' }, set })

  it('hides a series from the places the row says, as Grafana writes the three together, and the panels read them', () => {
    const row = { ...rowOf(base({})), hideTooltip: true, hideLegend: true }
    const out = written([row])[0]
    expect(out.set['custom.hideFrom']).toEqual({ legend: true, tooltip: true, viz: false })
    const panel = withOverrides('timeseries', [out])
    const field = fieldFor(panel, frame('a', [1]), 0)
    expect(hiddenFrom([field], 'tooltip').has(0)).toBe(true)
    expect(hiddenFrom([field], 'legend').has(0)).toBe(true)
    expect(hiddenFrom([field], 'viz').has(0)).toBe(false)
    expect(rowOf(out)).toMatchObject({ hideViz: false, hideTooltip: true, hideLegend: true })
    // all three off takes the key out
    expect(written([{ ...rowOf(out), hideTooltip: false, hideLegend: false }])[0].set).toEqual({})
    // a key an import kept inside it stays
    const imported = base({ 'custom.hideFrom': { legend: false, tooltip: false, viz: false, extra: 1 } })
    expect(written([{ ...rowOf(imported), hideViz: true }])[0].set['custom.hideFrom']).toEqual({ legend: false, tooltip: false, viz: true, extra: 1 })
  })

  it('writes the transform of a series where the stacking and the drawing read it', () => {
    const out = written([{ ...rowOf(base({})), transform: 'negative-Y' as const }])[0]
    expect(out.set['custom.transform']).toBe('negative-Y')
    const field = fieldFor(withOverrides('timeseries', [out]), frame('a', [1]), 0)
    expect(field.over?.transform).toBe('negative-Y')
    expect(stackPlanOf([field], { mode: 'normal' })[0]).toMatchObject({ negative: true })
    expect(written([{ ...rowOf(out), transform: '' as const }])[0].set).toEqual({})
  })

  it('writes the links of a series in Grafana\'s shape and the panels read them as links', () => {
    const row = { ...rowOf(base({})), links: [{ title: 'Docs', url: 'https://example.test/x', newTab: true, oneClick: false }, { title: '', url: '  ', newTab: false, oneClick: false }] }
    const out = written([row])[0]
    expect(out.set.links).toEqual([{ title: 'Docs', url: 'https://example.test/x', targetBlank: true }])
    expect(fieldFor(withOverrides('timeseries', [out]), frame('a', [1]), 0).links).toEqual([{ url: 'https://example.test/x', title: 'Docs', newTab: true }])
    expect(rowOf(out).links).toEqual([{ title: 'Docs', url: 'https://example.test/x', newTab: true, oneClick: false }])
    expect(written([{ ...rowOf(out), links: [] }])[0].set).toEqual({})
    // a link an import wrote with a key the row has no field for stays as it was while the row's links are not changed
    const imported = base({ links: [{ title: 'T', url: 'u', targetBlank: false, oneClick: true, extra: 'k' }] })
    expect(overridesOf([imported], overrideRows([imported]))).toEqual([imported])
  })

  it('writes the mappings of a table column and keeps the mappings the rows cannot say', () => {
    const kept = { type: 'special', options: { match: 'nan', result: { text: 'x' } } }
    const first = rowOf(base({ mappings: [kept] }))
    expect(first.mappings.map((m) => m.kind)).toEqual(['nan'])
    const added: MappingRow = { kind: 'value', from: '1', to: '', text: 'one', color: '' }
    const out = written([{ ...first, mappings: [...first.mappings, added] }])[0]
    expect(out.set.mappings).toEqual([kept, { type: 'value', options: { '1': { text: 'one', index: 0 } } }])
    // the table reads it for the column the override names
    const config = columnConfigOf(withOverrides('table', [out]), { key: 'a', label: 'a', numeric: false }, [])
    expect(config?.mappings).toEqual(out.set.mappings)
    expect(columnConfigOf(withOverrides('table', [{ matcher: { kind: 'byName', value: 'other' }, set: out.set }]), { key: 'a', label: 'a', numeric: false }, [])).toBeUndefined()
    expect(written([{ ...rowOf(out), mappings: [] }])[0].set).toEqual({})
  })

  it('writes a table column\'s hidden and inspect switches where the table reads them, only while on', () => {
    const col = { key: 'a', label: 'a', numeric: false }
    const none = columnConfigOf(withOverrides('table', [base({ unit: 's' })]), col, [])
    expect(none?.hidden).toBeUndefined()
    const out = written([{ ...rowOf(base({})), hideColumn: true, inspect: true }])[0]
    expect(out.set).toEqual({ 'custom.hidden': true, 'custom.inspect': true })
    const config = columnConfigOf(withOverrides('table', [out]), col, [])
    expect(config).toMatchObject({ hidden: true, inspect: true })
    expect(rowOf(out)).toMatchObject({ hideColumn: true, inspect: true })
    // turned off again they leave the override; a false an import wrote stays while the row does not change it
    expect(written([{ ...rowOf(out), hideColumn: false, inspect: false }])[0].set).toEqual({})
    const kept = base({ 'custom.hidden': false })
    expect(overridesOf([kept], overrideRows([kept]))).toEqual([kept])
    expect((overridesOf([kept], [{ ...rowOf(kept), unit: 's' }]) as Override[])[0].set).toEqual({ 'custom.hidden': false, unit: 's' })
    // only a table has the column to hide
    expect(pane('table', [out])).toContain('data-testid="panel-override-hide-column"')
    expect(pane('table', [out])).toContain('data-testid="panel-override-inspect"')
    for (const kind of ['timeseries', 'stat', 'barchart']) expect(pane(kind, [out]), kind).not.toContain('data-testid="panel-override-hide-column"')
  })

  it('writes the panel with the overrides through the form and back', () => {
    const p = withOverrides('timeseries', [])
    const form = { ...panelForm(p), overrides: [{ ...blankOverride(), value: 'a', hideViz: true, transform: 'constant' as const }] }
    const next = applyPanelForm(p, form)
    expect(next.overrides).toEqual([{ matcher: { kind: 'byName', value: 'a' }, set: { 'custom.hideFrom': { legend: false, tooltip: false, viz: true }, 'custom.transform': 'constant' } }])
    expect(panelForm(next).overrides[0]).toMatchObject({ hideViz: true, transform: 'constant' })
  })
})

describe('the overrides editor draws the controls for the kinds that read them', () => {
  const one: Override[] = [{ matcher: { kind: 'byNames', value: { mode: 'include', names: ['a'] } }, set: {} }, { matcher: { kind: 'byValue', value: { reducer: 'max', op: 'gt', value: 1 } }, set: {} }]

  it('draws the names mode and the value comparison for their matchers, and the links for the kinds that read an override\'s links', () => {
    const html = pane('timeseries', one)
    expect(html).toContain('data-testid="panel-override-mode"')
    expect(html).toContain('data-testid="panel-override-reducer"')
    expect(html).toContain('data-testid="panel-override-op"')
    for (const kind of ['timeseries', 'table']) expect(pane(kind, one), kind).toContain('data-testid="panel-override-link-add"')
    for (const kind of ['stat', 'gauge', 'bargauge', 'barchart', 'piechart', 'histogram', 'candlestick', 'trend', 'xychart', 'heatmap', 'state-timeline', 'status-history']) expect(pane(kind, one), kind).not.toContain('data-testid="panel-override-link-add"')
    // by-names text is a box of lines
    expect(html).toMatch(/<textarea[^>]*data-testid="panel-override-value"/)
  })

  it('keeps the typed text of a mapping row of an override in the box', () => {
    const r = { ...blankOverride(), value: 'a', mappings: [{ kind: 'range' as const, from: '1.', to: '-', text: '', color: '' }] }
    const form = { ...panelForm(withOverrides('table', [])), overrides: [r] }
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(OverridesEditor, { form, update: () => undefined, problem: () => undefined })))
    expect(html).toContain('value="1."')
    expect(html).toContain('value="-"')
  })

  it('judges the mapping rows of an override: a value taken twice, a range end that is no number', () => {
    const rows: MappingRow[] = [
      { kind: 'value', from: '1', to: '', text: 'a', color: '' }, { kind: 'value', from: '1', to: '', text: 'b', color: '' },
      { kind: 'range', from: 'x', to: '', text: '', color: '' },
    ]
    const p = withOverrides('table', [])
    const form = { ...panelForm(p), overrides: [{ ...blankOverride(), value: 'a', mappings: rows }] }
    expect(panelFormProblems(form, panelForm(p)).map((x) => `${x.field}:${x.code}`)).toEqual(['overrides.0.mappings.0.from:taken', 'overrides.0.mappings.1.from:taken', 'overrides.0.mappings.2.from:number'])
    // "1." and "-" typed on the way are no problem for a range end that is still being typed, as on the panel's own mappings
    expect(panelFormProblems({ ...form, overrides: [{ ...form.overrides[0], mappings: [{ kind: 'range', from: '1.', to: '5', text: '', color: '' }] }] }, panelForm(p))).toEqual([])
  })

  it('draws hide-from for the kinds that read it, the transform for time series and trend, and the mappings for a table', () => {
    for (const kind of ['timeseries', 'trend', 'barchart', 'histogram', 'candlestick', 'xychart', 'piechart']) expect(pane(kind, one), kind).toContain('data-testid="panel-override-hide"')
    for (const kind of ['stat', 'gauge', 'table', 'heatmap', 'logs']) expect(pane(kind, one), kind).not.toContain('data-testid="panel-override-hide"')
    // the places each kind reads: a bar chart, histogram and pie chart read the chart and the legend, not the tooltip
    for (const kind of ['barchart', 'histogram', 'piechart']) {
      expect(pane(kind, one), kind).toContain('data-testid="panel-override-hide-viz"')
      expect(pane(kind, one), kind).toContain('data-testid="panel-override-hide-legend"')
      expect(pane(kind, one), kind).not.toContain('data-testid="panel-override-hide-tooltip"')
    }
    for (const kind of ['timeseries', 'trend', 'candlestick', 'xychart']) expect(pane(kind, one), kind).toContain('data-testid="panel-override-hide-tooltip"')
    for (const kind of ['timeseries', 'trend']) expect(pane(kind, one), kind).toContain('data-testid="panel-override-transform"')
    for (const kind of ['barchart', 'xychart', 'table', 'stat']) expect(pane(kind, one), kind).not.toContain('data-testid="panel-override-transform"')
    expect(pane('table', one)).toContain('data-testid="panel-override-mappings"')
    for (const kind of ['timeseries', 'stat', 'barchart']) expect(pane(kind, one), kind).not.toContain('data-testid="panel-override-mappings"')
  })
})

describe('the dashboard annotation layers that start switched off', () => {
  it('writes the layers in the dashboard ext and the dashboard reads them as off', () => {
    const d = blankDashboard('c')
    const form = settingsForm(d, 'private')
    expect(form.annHidden).toEqual([])
    const next = applySettings(d, { ...form, annHidden: ['warning', 'rollout'] })
    expect(next.spec.ext?.['kubeast.annotations']).toEqual({ hidden: ['rollout', 'warning'] })
    expect(annotationStartOf(next.spec).off).toEqual(['rollout', 'warning'])
    expect(settingsForm(next, 'private').annHidden).toEqual(['rollout', 'warning'])
    // taking them back off takes the key out
    expect(applySettings(next, { ...settingsForm(next, 'private'), annHidden: [] }).spec.ext).toBeUndefined()
  })

  it('keeps the other annotation keys and a layer name it does not know', () => {
    const d = blankDashboard('c')
    const had = { ...d, spec: { ...d.spec, ext: { 'kubeast.annotations': { rollouts: true, hidden: ['note', 'later'], enable: { event: false }, hide: ['query'] } } } }
    const form = settingsForm(had, 'private')
    expect(form.annHidden).toEqual(['note'])
    const next = applySettings(had, { ...form, annHidden: ['note', 'event'] })
    expect(next.spec.ext?.['kubeast.annotations']).toEqual({ hidden: ['event', 'note', 'later'], rollouts: true, enable: { event: false }, hide: ['query'] })
  })
})
