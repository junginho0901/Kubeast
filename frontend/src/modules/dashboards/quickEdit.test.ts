import { describe, expect, it, vi } from 'vitest'

import { panelForm } from './edit/draft'
import type { Dashboard, Panel } from './model'
import {
  carriedQuickEdit, carryQuickEdit, dropCarriedQuickEdit, patchBetween, patchWithPreset, presetsFor, rebasePatch, quickEditApply, quickEditBlock, quickEditForm,
  quickEditOffered, quickEditOptionDefs, quickEditProblems, saveQuickEdit,
} from './quickEdit'
import { EXPLORE_EVENT, exploreKeyTarget, explorePanel, listenExplore } from './viewWiring'

const series: Panel = { kind: 'timeseries', title: 'cpu', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], fieldDefaults: { unit: 'percent', min: 0, max: 100, thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 80, color: 'state-crit' }] } } }
const may = { mayWrite: true, editing: false, preview: false, large: false }

describe('the quick edit of a panel', () => {
  it('is offered only to a person who may write, on the view, to a panel that draws values', () => {
    expect(quickEditOffered(series, may)).toBe(true)
    expect(quickEditOffered(series, { ...may, mayWrite: false })).toBe(false)
    expect(quickEditOffered(series, { ...may, editing: true })).toBe(false)
    expect(quickEditOffered(series, { ...may, preview: true })).toBe(false)
    expect(quickEditOffered(series, { ...may, large: true })).toBe(false)
    expect(quickEditOffered({ kind: 'text', title: 't' }, may)).toBe(false)
    expect(quickEditOffered(undefined, may)).toBe(false)
  })

  it('judges the numbers by the panel editor\'s rule', () => {
    const f = quickEditForm(series)
    expect(quickEditProblems(series, {})).toEqual([])
    expect(quickEditProblems(series, { min: 'x' }).map((p) => p.field)).toEqual(['min'])
    expect(quickEditProblems(series, { min: '200' }).map((p) => p.code)).toEqual(['minMax'])
    expect(quickEditProblems(series, { steps: [f.steps[0], { ...f.steps[1], value: '' }] }).map((p) => p.field)).toEqual(['steps.1.value'])
  })

  it('writes the fields as the editor writes them and leaves the rest of the panel alone', () => {
    const f = quickEditForm(series)
    expect(quickEditApply(series, {})).toBe(series)
    const out = quickEditApply(series, { unit: 'bytes', max: '50', steps: [f.steps[0], { ...f.steps[1], value: '40' }] })
    expect(out.fieldDefaults).toMatchObject({ unit: 'bytes', min: 0, max: 50, thresholds: { steps: [{ color: 'state-ok' }, { value: 40, color: 'state-crit' }] } })
    expect(out.queries).toEqual(series.queries)
    expect(out.title).toBe('cpu')
    expect(panelForm(out).max).toBe('50')
    expect(series.fieldDefaults?.max).toBe(100)
  })

  it('has the editor\'s legend and tooltip controls for a time series and none for a kind without them', () => {
    expect(quickEditOptionDefs('timeseries').map((d) => d.id)).toEqual(['legend.show', 'legend.mode', 'legend.placement', 'legend.calcs', 'tooltip.mode', 'tooltip.sort', 'tooltip.hideZeros'])
    expect(quickEditOptionDefs('stat')).toEqual([])
  })

  it('writes a preset of the same kind over the panel as a patch, keeping the panel\'s queries and title', () => {
    const style = { kind: 'timeseries', fieldDefaults: { unit: 'bytes', max: 10 }, options: { legend: { showLegend: false } } }
    const patch = patchWithPreset(series, { min: '5' }, style)
    const out = quickEditApply(series, patch)
    // a preset is the whole look, as in the panel editor: it replaces the field defaults, the panel's name, queries and title stay
    expect(out.fieldDefaults).toEqual({ unit: 'bytes', max: 10 })
    expect(out.options).toMatchObject({ legend: { showLegend: false } })
    expect(out.queries).toEqual(series.queries)
    expect(presetsFor(series, [{ name: 'a', style }, { name: 'b', style: { kind: 'stat' } }]).map((p) => p.name)).toEqual(['a'])
  })
})

const doc = (panels: Record<string, Panel>): Dashboard => ({ apiVersion: 'v1', kind: 'Dashboard', metadata: { id: 'd1', name: 'n', title: 'T', version: 3, scope: { cluster: '*' } }, spec: { panels, layout: { items: [] } } } as unknown as Dashboard)
const failure = (status: number, detail: string) => Object.assign(new Error(`status ${status}`), { response: { status, data: { detail } } })
const api = () => ({
  validate: vi.fn(async () => ({ valid: true, problems: [] })),
  create: vi.fn(),
  update: vi.fn(async () => ({ dashboard: doc({}), visibility: 'private' })),
}) as unknown as Parameters<typeof saveQuickEdit>[0] & { update: ReturnType<typeof vi.fn> }

describe('the save of a quick edit', () => {
  const lib: Panel = { kind: 'timeseries', fieldDefaults: { unit: 'percent' }, libraryPanel: { id: 'lib-1', version: 3 } }

  it('refuses a library panel, whose changed values a save would drop under a "saved"', async () => {
    expect(quickEditBlock(lib)).toBe('library')
    expect(quickEditBlock(series)).toBeNull()
    const a = api()
    const out = await saveQuickEdit(a, { id: 'd1', dashboard: doc({ a: lib }), name: 'a', panel: quickEditApply(lib, { unit: 'bytes' }), libraryWords: 'edit it in the library' })
    expect(out).toEqual({ kind: 'refused', reason: 'edit it in the library' })
    expect(a.update).not.toHaveBeenCalled()
  })

  it('writes an own panel at the version read, with the panel put in its place', async () => {
    const a = api()
    const out = await saveQuickEdit(a, { id: 'd1', dashboard: doc({ a: series }), name: 'a', panel: quickEditApply(series, { max: '50' }), libraryWords: 'x' })
    expect(out).toEqual({ kind: 'saved' })
    const body = (a.update.mock.calls[0] as unknown as [string, { dashboard: Dashboard; message: string }])[1]
    expect(body.dashboard.spec.panels.a.fieldDefaults?.max).toBe(50)
    expect(body.message).toBe('Quick edit: a')
  })

  it('says a conflict as a conflict, never writing over the newer version', async () => {
    const a = api()
    a.update.mockRejectedValueOnce(failure(409, 'The dashboard is at version 5, not 3: read it again'))
    const out = await saveQuickEdit(a, { id: 'd1', dashboard: doc({ a: series }), name: 'a', panel: quickEditApply(series, { max: '50' }), libraryWords: 'x' })
    expect(out.kind).toBe('conflict')
    expect(a.update).toHaveBeenCalledTimes(1)
  })

  it('carries what was typed over a re-read, for that dashboard only, to a newer version only, until it is dropped', () => {
    carryQuickEdit('d1', 'a', { max: '50' }, panelForm(series), 3)
    expect(carriedQuickEdit('d1', 5)).toMatchObject({ name: 'a', patch: { max: '50' } })
    expect(carriedQuickEdit('d2', 5)).toBeNull()
    // the re-read gave no newer version (it failed, or nothing was newer): a later view of the same version does not get it
    expect(carriedQuickEdit('d1', 3)).toBeNull()
    dropCarriedQuickEdit()
    expect(carriedQuickEdit('d1', 5)).toBeNull()
  })

  const withOptions = (options: Record<string, unknown>): Panel => ({ ...series, options })
  const rebase = (base: Panel, mine: Parameters<typeof quickEditApply>[1], theirs: Panel) => rebasePatch(panelForm(base), mine, panelForm(theirs))

  it('lays only the options I changed over the newer panel: my legend off keeps the tooltip the other person set', () => {
    const base = withOptions({ legend: { showLegend: true }, tooltip: { mode: 'single' } })
    const mine = patchBetween(base, withOptions({ legend: { showLegend: false }, tooltip: { mode: 'single' } }))
    expect(Object.keys(mine)).toEqual(['options'])
    const theirs = withOptions({ legend: { showLegend: true }, tooltip: { mode: 'multi' } })
    const out = rebase(base, mine, theirs)
    expect(out.clashed).toEqual([])
    const merged = quickEditApply(theirs, out.patch)
    expect(merged.options).toEqual({ legend: { showLegend: false }, tooltip: { mode: 'multi' } })
  })

  it('leaves a field the other person changed too as they saved it, and names it', () => {
    const base = withOptions({ legend: { showLegend: true }, tooltip: { mode: 'single' } })
    const mine = patchBetween(base, withOptions({ legend: { showLegend: false }, tooltip: { mode: 'none' } }))
    const theirs = withOptions({ legend: { showLegend: true }, tooltip: { mode: 'multi' } })
    const out = rebase(base, mine, theirs)
    expect(out.clashed).toEqual(['options.tooltip.mode'])
    expect(quickEditApply(theirs, out.patch).options).toEqual({ legend: { showLegend: false }, tooltip: { mode: 'multi' } })
    // a plain field: the unit both of us changed stays theirs and is named, one only I changed is mine
    const u = rebase(series, { unit: 'bytes', max: '50' }, { ...series, fieldDefaults: { ...series.fieldDefaults, unit: 'seconds' } })
    expect(u.clashed).toEqual(['unit'])
    expect(u.patch).toEqual({ max: '50' })
  })

  it('lays a threshold step I changed over the newer panel by step, keeping the step the other person changed', () => {
    const base: Panel = { ...series, fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 60, color: 'state-warn' }, { value: 80, color: 'state-crit' }] } } }
    const f = panelForm(base)
    const mine = { steps: [f.steps[0], { ...f.steps[1], value: '65' }, f.steps[2]] }
    const theirs: Panel = { ...series, fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 60, color: 'state-warn' }, { value: 90, color: 'state-crit' }] } } }
    const out = rebase(base, mine, theirs)
    expect(out.clashed).toEqual([])
    expect(panelForm(quickEditApply(theirs, out.patch)).steps.map((s) => s.value)).toEqual(['', '65', '90'])
  })
})

describe('the "p x" event', () => {
  it('goes where the menu\'s Explore item goes, and nowhere when the menu says Explore opens nothing (another cluster)', () => {
    expect(exploreKeyTarget('/dashboards/explore?q=1')).toBe('/dashboards/explore?q=1')
    expect(exploreKeyTarget('/dashboards/explore?q=1', 'Explore reads kind-b')).toBeNull()
    expect(exploreKeyTarget(null)).toBeNull()
  })

  it('opens Explore only for the panel of the box it names', () => {
    const target = new EventTarget()
    const opened: string[] = []
    const off = ['cpu', 'mem'].map((n) => listenExplore(target, n, () => opened.push(n)))
    expect(EXPLORE_EVENT).toBe('kubeast:panel-explore')
    explorePanel(target, 'cpu')
    explorePanel(target, 'other')
    expect(opened).toEqual(['cpu'])
    off[0]()
    explorePanel(target, 'cpu')
    explorePanel(target, 'mem')
    expect(opened).toEqual(['cpu', 'mem'])
  })
})
