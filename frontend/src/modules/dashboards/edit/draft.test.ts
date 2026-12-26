import { describe, expect, it } from 'vitest'

import type { Dashboard, Panel, Variable } from '../model'
import {
  applyPanelForm, applySettings, applyVariableForm, blankDashboard, blankPanel, moveVariable, newPanelKey, nextRefId, panelForm, panelFormProblems,
  placeProblems, readOptions, settingsForm, settingsProblems, slugOf, variableForm, variableProblems, writeOptions,
} from './draft'

// The editor's forms over the document: a panel, a variable and the settings read into fields and written back,
// changing only what the person changed, with the service's checks next to the fields.

const imported: Panel = {
  kind: 'stat', title: 'CPU', description: 'Busy CPU',
  queries: [{ refId: 'A', store: 'prometheus', expr: 'sum(rate(x[5m]))', legend: '{{pod}}', ext: { interval: '1m' } }],
  fieldDefaults: { unit: 'percent', min: 0, max: 100, decimals: 1, thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 80, color: 'state-crit' }] }, mappings: [{ type: 'value' }], links: [{ url: 'https://x' }] },
  overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { unit: 'bytes' } }],
  transforms: [{ id: 'reduce' }],
  options: { reduceOptions: { calcs: ['lastNotNull'] }, colorMode: 'value' },
  ext: { 'fieldConfig.defaults.color': { mode: 'continuous-GrYlRd' }, pluginVersion: '13.3.0' },
}

describe('the panel form', () => {
  it('gives back the same panel when nothing was changed', () => {
    expect(applyPanelForm(imported, panelForm(imported))).toBe(imported)
  })

  it('writes what changed and keeps every field the form has none for', () => {
    const f = panelForm(imported)
    const out = applyPanelForm(imported, { ...f, title: 'CPU busy', unit: 'percentunit', max: '1', queries: [...f.queries, { refId: nextRefId(f.queries), store: 'prometheus', expr: 'up' }] })
    expect(out.title).toBe('CPU busy')
    expect(out.fieldDefaults).toEqual({ ...imported.fieldDefaults, unit: 'percentunit', max: 1 })
    expect(out.queries).toEqual([imported.queries![0], { refId: 'B', store: 'prometheus', expr: 'up' }])
    expect([out.overrides, out.transforms, out.ext, out.options, out.description]).toEqual([imported.overrides, imported.transforms, imported.ext, imported.options, imported.description])
    expect(imported.title).toBe('CPU')
  })

  it('writes thresholds, a fixed colour in a theme token, options as JSON, and leaves out what is emptied', () => {
    const f = panelForm(imported)
    const out = applyPanelForm(imported, {
      ...f, description: '', min: '', colorMode: 'fixed', colorToken: 'series-3',
      steps: [{ value: '', color: 'state-ok' }, { value: '50', color: 'state-warn' }, { value: '90', color: 'state-crit' }],
      options: '{"colorMode": "background"}',
    })
    expect(out.description).toBeUndefined()
    expect(out.fieldDefaults?.min).toBeUndefined()
    expect(out.fieldDefaults?.color).toEqual({ mode: 'fixed', token: 'series-3' })
    expect(out.fieldDefaults?.thresholds).toEqual({ mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 50, color: 'state-warn' }, { value: 90, color: 'state-crit' }] })
    expect(out.options).toEqual({ colorMode: 'background' })
    expect(applyPanelForm(imported, { ...f, thresholds: false, options: '' }).fieldDefaults?.thresholds).toBeUndefined()
  })

  it("writes a text panel's mode and Markdown into its options, keeping the others", () => {
    const text: Panel = { kind: 'text', options: { mode: 'markdown', content: '# a', code: { language: 'go' } } }
    const out = applyPanelForm(text, { ...panelForm(text), textContent: '# b\n\nmore' })
    expect(out.options).toEqual({ mode: 'markdown', content: '# b\n\nmore', code: { language: 'go' } })
    expect(blankPanel('text')).toEqual({ kind: 'text', title: '', options: { mode: 'markdown', content: '' } })
    expect(blankPanel('timeseries').queries).toEqual([{ refId: 'A', store: 'prometheus', expr: '' }])
  })

  it('says the problems the service would: query letters, an empty query that runs, numbers, steps that go down, JSON', () => {
    const f = panelForm(imported)
    expect(panelFormProblems(f)).toEqual([])
    expect(panelFormProblems({
      ...f,
      queries: [{ refId: 'A', store: 'prometheus', expr: ' ' }, { refId: 'A', store: 'prometheus', expr: 'up' }, { refId: '', expr: '' }, { refId: 'D', store: 'prometheus', expr: '', hide: true }],
      min: 'low', decimals: '1.5', steps: [{ value: '', color: 'state-ok' }, { value: '80', color: 'state-warn' }, { value: '70', color: 'state-crit' }, { value: '', color: 'state-crit' }],
      options: '[1]',
    }).map((p) => `${p.field}:${p.code}`)).toEqual([
      'queries.0.expr:required', 'queries.1.refId:taken', 'queries.2.refId:required', 'min:number', 'decimals:whole', 'steps.2.value:order', 'steps.3.value:required', 'options:json',
    ])
  })

  it('names the next query and the next panel key as the grid writes them', () => {
    expect(nextRefId([{ refId: 'A' }, { refId: 'C' }])).toBe('B')
    expect(nextRefId(Array.from({ length: 26 }, (_, i) => ({ refId: String.fromCharCode(65 + i) })))).toBe('A1')
    expect(newPanelKey({ 'panel-1': { kind: 'text' }, 'panel-3': { kind: 'text' } })).toBe('panel-4')
    expect(newPanelKey({ 'panel-2': { kind: 'text' } })).toBe('panel-3')
  })

  it('checks a place in numbers: whole numbers, one cell at least, inside the 24 columns', () => {
    expect(placeProblems({ section: 0, x: '0', y: '3', w: '24', h: '1' })).toEqual([])
    expect(placeProblems({ section: 0, x: '', y: '-1', w: '0', h: '2.5' }).map((p) => `${p.field}:${p.code}`)).toEqual(['x:required', 'y:range', 'w:range', 'h:whole'])
    expect(placeProblems({ section: 0, x: '20', y: '0', w: '6', h: '4' })).toEqual([{ field: 'w', code: 'gridWidth' }])
  })
})

describe('the variable form', () => {
  const query: Variable = { name: 'ns', label: 'Namespace', kind: 'query', store: 'prometheus', query: { fn: 'label_values', expr: 'kube_pod_info', label: 'namespace' }, regex: '/^kube/', sort: 1, refresh: 'timeRange', multi: true, includeAll: true, allValue: '.*', current: { text: 'a', value: 'a' }, ext: { definition: 'label_values(kube_pod_info, namespace)' } }

  it('gives back the same variable when nothing was changed, and keeps what it has no field for', () => {
    expect(applyVariableForm(query, variableForm(query))).toBe(query)
    const out = applyVariableForm(query, { ...variableForm(query), queryLabel: 'pod', multi: false })
    expect(out).toEqual({ ...query, query: { fn: 'label_values', expr: 'kube_pod_info', label: 'pod' }, multi: undefined } as unknown as Variable)
    expect('multi' in out).toBe(false)
    expect(out.ext).toEqual(query.ext)
  })

  it('reads and writes Grafana custom options, a comma escaped and text : value', () => {
    expect(readOptions('a, b , c\\,d, Big : big')).toEqual([{ text: 'a', value: 'a' }, { text: 'b', value: 'b' }, { text: 'c,d', value: 'c,d' }, { text: 'Big', value: 'big' }])
    expect(writeOptions(readOptions('a, c\\,d, Big : big'))).toBe('a, c\\,d, Big : big')
  })

  it('makes each kind with its own fields only', () => {
    const custom = applyVariableForm(undefined, { ...variableForm(), name: 'size', kind: 'custom', options: 'small, Big : big', includeAll: true })
    expect(custom).toEqual({ name: 'size', kind: 'custom', options: [{ text: 'small', value: 'small' }, { text: 'Big', value: 'big' }], includeAll: true })
    const interval = applyVariableForm(undefined, { ...variableForm(), name: 'step', kind: 'interval', options: '1m, 5m', auto: true, autoCount: '50', autoMin: '30s' })
    expect(interval).toEqual({ name: 'step', kind: 'interval', options: [{ text: '1m', value: '1m' }, { text: '5m', value: '5m' }], ext: { auto: true, auto_count: 50, auto_min: '30s' } })
    expect(variableForm(interval)).toMatchObject({ options: '1m, 5m', auto: true, autoCount: '50', autoMin: '30s' })
    const box = applyVariableForm(undefined, { ...variableForm(), name: 'q', kind: 'textbox', value: 'api', hide: '1' })
    expect(box).toEqual({ name: 'q', kind: 'textbox', hide: 1, current: { text: 'api', value: 'api' }, ext: { query: 'api' } })
    expect(variableForm(box).value).toBe('api')
    const toCluster = applyVariableForm(query, { ...variableForm(query), kind: 'cluster' })
    expect([toCluster.store, toCluster.query, toCluster.options, toCluster.multi, toCluster.label]).toEqual([undefined, undefined, undefined, true, 'Namespace'])
  })

  it('drops the saved value when a variable becomes a cluster one, and keeps the value of one that was', () => {
    const env: Variable = { name: 'env', kind: 'custom', options: [{ text: 'prod', value: 'prod' }], current: { text: 'prod', value: 'prod' } }
    expect(applyVariableForm(env, { ...variableForm(env), kind: 'cluster' })).not.toHaveProperty('current')
    const cluster: Variable = { name: 'cluster', kind: 'cluster', current: { value: 'c1' } }
    expect(applyVariableForm(cluster, { ...variableForm(cluster), label: 'Cluster' }).current).toEqual({ value: 'c1' })
  })

  it('keeps a switch or adhoc variable as imported but its name, label and display', () => {
    const sw: Variable = { name: 'on', kind: 'switch', options: [{ text: 'On', value: 'true' }, { text: 'Off', value: 'false' }], current: { value: 'true' } }
    expect(applyVariableForm(sw, { ...variableForm(sw), label: 'Enabled', hide: '2' })).toEqual({ ...sw, label: 'Enabled', hide: 2 })
  })

  it('says a bad or taken name and what each kind needs', () => {
    const at = (f: ReturnType<typeof variableForm>, others: string[] = []) => variableProblems(f, others).map((p) => `${p.field}:${p.code}`)
    expect(at(variableForm(query))).toEqual([])
    expect(at({ ...variableForm(query), name: '9x' })).toEqual(['name:name'])
    expect(at(variableForm(query), ['ns'])).toEqual(['name:taken'])
    expect(at({ ...variableForm(query), name: '', queryLabel: '' })).toEqual(['name:required', 'queryLabel:required'])
    expect(at({ ...variableForm(), name: 'v', kind: 'custom', options: ' , ' })).toEqual(['options:required'])
    expect(at({ ...variableForm(), name: 'v', kind: 'interval', options: '', auto: true, autoCount: 'x' })).toEqual(['autoCount:whole'])
  })

  it('moves a variable up and down in the order they are worked out', () => {
    const vars: Variable[] = [{ name: 'a', kind: 'custom' }, { name: 'b', kind: 'custom' }, { name: 'c', kind: 'custom' }]
    expect(moveVariable(vars, 2, -1).map((v) => v.name)).toEqual(['a', 'c', 'b'])
    expect(moveVariable(vars, 0, 1).map((v) => v.name)).toEqual(['b', 'a', 'c'])
    expect(moveVariable(vars, 0, -1)).toBe(vars)
    expect(moveVariable(vars, 2, 1)).toBe(vars)
  })
})

describe('the settings form', () => {
  const d: Dashboard = { ...blankDashboard('c1'), metadata: { name: 'nodes', title: 'Nodes', tags: ['k8s'], folder: 'ops', scope: { cluster: 'c1' }, id: 'x', version: 4 }, spec: { time: { from: 'now-1h', to: 'now' }, refresh: '30s', panels: { a: { kind: 'text' } }, layout: { items: [] } } }

  it('writes the metadata and the opening time back, keeping the id and the version read', () => {
    const out = applySettings(d, { ...settingsForm(d, 'shared'), title: ' Node load ', tags: 'k8s, nodes ,', cluster: '*', refresh: '', cursorSync: 'shared' })
    expect(out.metadata).toEqual({ name: 'nodes', title: 'Node load', tags: ['k8s', 'nodes'], folder: 'ops', scope: { cluster: '*' }, id: 'x', version: 4 })
    expect([out.spec.refresh, out.spec.cursorSync, out.spec.panels]).toEqual([undefined, 'shared', d.spec.panels])
  })

  it('says the service rules: title, name, folder length and a refresh of at least 10s', () => {
    const f = settingsForm(d, 'private')
    expect(settingsProblems(f)).toEqual([])
    expect(settingsProblems({ ...f, title: ' ', name: 'Bad Name', folder: 'x'.repeat(101), timeTo: '', refresh: '5s' }).map((p) => `${p.field}:${p.code}`)).toEqual(['title:required', 'name:slug', 'folder:tooLong', 'timeTo:required', 'refresh:refresh'])
    expect(settingsProblems({ ...f, refresh: '1d' })).toEqual([])
    expect(settingsProblems({ ...f, refresh: 'often' }).map((p) => p.code)).toEqual(['refresh'])
  })

  it('writes the annotations into the dashboard\'s ext and removes the key when nothing is chosen, keeping other keys', () => {
    const base = settingsForm(d, 'private')
    expect([base.annRollouts, base.annEvents, base.annNamespace, base.annQueries]).toEqual([false, 'none', '', ''])
    const on = applySettings(d, { ...base, annRollouts: true, annEvents: 'warning', annNamespace: ' apps ', annQueries: 'up == 0\n\n ALERTS ' })
    expect(on.spec.ext).toEqual({ 'kubeast.annotations': { rollouts: true, events: 'warning', namespace: 'apps', queries: ['up == 0', 'ALERTS'] } })
    const again = settingsForm(on, 'private')
    expect([again.annRollouts, again.annEvents, again.annNamespace, again.annQueries]).toEqual([true, 'warning', 'apps', 'up == 0\nALERTS'])
    const withOther = { ...on, spec: { ...on.spec, ext: { ...on.spec.ext, other: 1 } } }
    expect(applySettings(withOther, { ...again, annRollouts: false, annEvents: 'none', annQueries: '' }).spec.ext).toEqual({ other: 1 })
    expect(applySettings(on, { ...again, annRollouts: false, annEvents: 'none', annQueries: '' }).spec.ext).toBeUndefined()
  })

  it('keeps the annotation keys the form does not hold (enable, hide, others) when the settings are applied', () => {
    const keys = { enable: { note: false }, hide: ['event'], other: 1 }
    const withKeys = { ...d, spec: { ...d.spec, ext: { 'kubeast.annotations': { events: 'all', ...keys } } } }
    const form = settingsForm(withKeys, 'private')
    expect(applySettings(withKeys, { ...form, title: 'New title' }).spec.ext).toEqual({ 'kubeast.annotations': { events: 'all', ...keys } })
    expect(applySettings(withKeys, { ...form, annEvents: 'none' }).spec.ext).toEqual({ 'kubeast.annotations': keys })
    const onlyKeys = { ...d, spec: { ...d.spec, ext: { 'kubeast.annotations': { enable: { note: false } } } } }
    expect(applySettings(onlyKeys, settingsForm(onlyKeys, 'private')).spec.ext).toEqual({ 'kubeast.annotations': { enable: { note: false } } })
  })

  it('says what an annotation field may hold: a namespace name, three queries, no variable', () => {
    const f = settingsForm(d, 'private')
    expect(settingsProblems({ ...f, annNamespace: 'Bad Name' }).map((p) => `${p.field}:${p.code}`)).toEqual(['annNamespace:slug'])
    expect(settingsProblems({ ...f, annQueries: 'a\nb\nc\nd' }).map((p) => `${p.field}:${p.code}`)).toEqual(['annQueries:tooMany'])
    expect(settingsProblems({ ...f, annQueries: 'up{pod="$pod"}' }).map((p) => `${p.field}:${p.code}`)).toEqual(['annQueries:variable'])
    expect(settingsProblems({ ...f, annQueries: 'up\nrate(x[5m])' })).toEqual([])
  })

  it('makes a name from a title the service takes', () => {
    expect(slugOf('Node Exporter / Full!')).toBe('node-exporter-full')
    expect(slugOf('Über Kubernetes ノード')).toBe('uber-kubernetes')
    expect(slugOf('ノード')).toBe('dashboard')
    expect(slugOf('a'.repeat(70))).toHaveLength(63)
  })
})

describe('an untouched old mapping row after a row above it is removed', () => {
  const old: Panel = { kind: 'stat', fieldDefaults: { mappings: [{ type: 'value', options: { up: { result: { text: 'Up' } } } }, { type: 'range', options: { from: 10, to: 20, result: { text: 'mid' } } }, { type: 'range', options: { result: { text: 'open' } } }] } }

  it('is not judged again, its place having moved', () => {
    const saved = panelForm(old)
    const f = { ...saved, mappings: saved.mappings.slice(1) }
    expect(panelFormProblems(f, saved)).toEqual([])
  })

  it('still judges a row the person changed', () => {
    const saved = panelForm(old)
    const f = { ...saved, mappings: saved.mappings.map((m) => (m.text === 'mid' ? { ...m, from: 'x' } : m)) }
    expect(panelFormProblems(f, saved).map((p) => p.field)).toEqual(['mappings.1.from'])
  })
})

describe('a date variable form', () => {
  it('writes the day, format and zone, and drops them when the kind changes', () => {
    const f = { ...variableForm(), name: 'day', kind: 'date', value: '2026-12-10', dateFormat: 'DD.MM.YYYY', dateZone: 'Asia/Seoul' }
    expect(variableProblems(f, [])).toEqual([])
    const v = applyVariableForm(undefined, f)
    expect(v).toMatchObject({ kind: 'date', current: { value: '2026-12-10' }, ext: { format: 'DD.MM.YYYY', timezone: 'Asia/Seoul' } })
    expect(variableForm(v)).toMatchObject({ value: '2026-12-10', dateFormat: 'DD.MM.YYYY', dateZone: 'Asia/Seoul' })
    expect(variableProblems({ ...f, value: '2026-02-30', dateZone: 'Mars/Base' }, []).map((p) => p.code)).toEqual(['day', 'zone'])
    expect(applyVariableForm(v, { ...f, kind: 'textbox', value: 'x' }).ext).toEqual({ query: 'x' })
  })
})

describe('leaving a panel out of the ad hoc filters', () => {
  it('is written into ext beside what ext already holds, and taken out again', () => {
    const p: Panel = { kind: 'stat', ext: { type: 'stat' } }
    expect(panelForm(p).adhocExclude).toBe(false)
    const on = applyPanelForm(p, { ...panelForm(p), adhocExclude: true })
    expect(on.ext).toEqual({ type: 'stat', 'adhoc.exclude': true })
    expect(panelForm(on).adhocExclude).toBe(true)
    expect(applyPanelForm(on, { ...panelForm(on), adhocExclude: false }).ext).toEqual({ type: 'stat' })
    const only: Panel = { kind: 'stat', ext: { 'adhoc.exclude': true } }
    expect(applyPanelForm(only, { ...panelForm(only), adhocExclude: false }).ext).toBeUndefined()
    // a panel the form did not change keeps its ext as it was
    expect(applyPanelForm(on, panelForm(on)).ext).toEqual(on.ext)
  })
})

describe('the transparent background', () => {
  it('is written into ext beside what ext already holds, and taken out again', () => {
    const p: Panel = { kind: 'stat', ext: { type: 'stat' } }
    const on = applyPanelForm(p, { ...panelForm(p), transparent: true })
    expect(on.ext).toEqual({ type: 'stat', transparent: true })
    expect(panelForm(on).transparent).toBe(true)
    expect(applyPanelForm(on, { ...panelForm(on), transparent: false }).ext).toEqual({ type: 'stat' })
    expect(applyPanelForm({ kind: 'stat', ext: { transparent: true } }, { ...panelForm({ kind: 'stat', ext: { transparent: true } }), transparent: false }).ext).toBeUndefined()
  })

  it('leaves a panel that is not changed as the same object', () => {
    const p: Panel = { kind: 'stat', ext: { transparent: true } }
    expect(applyPanelForm(p, panelForm(p))).toBe(p)
  })
})

describe('a panel\'s click that sets a variable', () => {
  const table: Panel = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], ext: { transparent: true } }

  it('writes the column and the variable into ext, and removes the key when either is empty, keeping the other keys', () => {
    const f = panelForm(table)
    expect([f.rowColumn, f.rowVariable]).toEqual(['', ''])
    const on = applyPanelForm(table, { ...f, rowColumn: ' pod ', rowVariable: 'pick' })
    expect(on.ext).toEqual({ transparent: true, 'kubeast.rowSelect': { column: 'pod', variable: 'pick' } })
    const back = panelForm(on)
    expect([back.rowColumn, back.rowVariable]).toEqual(['pod', 'pick'])
    expect(applyPanelForm(on, { ...back, rowVariable: '' }).ext).toEqual({ transparent: true })
    const only: Panel = { ...table, ext: { 'kubeast.rowSelect': { column: 'pod', variable: 'pick' } } }
    expect(applyPanelForm(only, { ...panelForm(only), rowColumn: '' }).ext).toBeUndefined()
    expect(applyPanelForm(on, back)).toBe(on)
  })
})

describe('the lock of a dashboard (ext.editable)', () => {
  const d: Dashboard = { ...blankDashboard('c1'), metadata: { name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, id: 'x', version: 4 }, spec: { time: { from: 'now-1h', to: 'now' }, panels: {}, layout: { items: [] }, ext: { editable: false, keep: 1 } } }
  it('reads editable false as locked and writes the lock and its lifting, keeping the other keys', () => {
    expect(settingsForm(d, 'shared').locked).toBe(true)
    expect(applySettings(d, { ...settingsForm(d, 'shared'), locked: false }).spec.ext).toEqual({ editable: true, keep: 1 })
    const open = { ...d, spec: { ...d.spec, ext: undefined } }
    expect(settingsForm(open, 'shared').locked).toBe(false)
    expect(applySettings(open, { ...settingsForm(open, 'shared'), locked: true }).spec.ext).toEqual({ editable: false })
  })
  it('writes nothing for the lock when it was not changed', () => {
    const open = { ...d, spec: { ...d.spec, ext: undefined } }
    expect(applySettings(open, settingsForm(open, 'shared')).spec.ext).toBeUndefined()
    expect(applySettings(d, settingsForm(d, 'shared')).spec.ext).toEqual({ editable: false, keep: 1 })
  })
})
