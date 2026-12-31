// The panels whose look is kept, made from the editor's option table and the other places the editor and the AI write
// from. Only the writer calls this (savedLookWrite.test.ts): the documents it makes are kept in baseline/documents.json,
// so an option added later does not change what the saved looks are drawn from until the baseline is written again.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import type { Override, Panel, Query } from '../model'
import { CUSTOM_KEY, OPTION_DEFS, writeAt, type OptionDef } from '../edit/panel/optionTable'
import { KIND_OPTIONS } from '../edit/panel/optionSpecs'
import { OVERRIDE_KEYS } from '../edit/overrides'
import { PANEL_BODIES } from '../panels/bodies'
import type { LookDoc } from './look'

type Bag = Record<string, unknown>

const DASHBOARDS = '../services/dashboards-service-go/internal/importer/grafana/testdata/saved-look'
const AI_KEYS = '../services/ai-service/tests/fixtures/dashboard_builder_draw_keys.json'

function queriesOf(kind: string): Query[] {
  if (kind === 'logs') return [{ refId: 'A', store: 'loki', expr: '{namespace="shop"}' }]
  if (kind === 'table') return [{ refId: 'A', store: 'prometheus', expr: 'sum by (pod) (up)', instant: true }]
  if (kind === 'slo') return [{ refId: 'A', store: 'prometheus', expr: 'sum by (code) (calls)' }, { refId: 'B', store: 'prometheus', expr: 'sum by (code) (failed)' }]
  return [{ refId: 'A', store: 'prometheus', expr: 'sum by (pod) (up)', legend: '{{pod}}' }]
}

// what a kind needs written before it draws anything at all
function needed(kind: string): Bag {
  if (kind === 'text') return { mode: 'markdown', content: '# Title\n\n- **bold** `code`\n- [link](https://example.com)\n\n| a | b |\n|---|---|\n| 1 | 2 |' }
  if (kind === 'nodeGraph') return { namespace: 'shop' }
  if (kind === 'canvas') return { root: { elements: CANVAS_ELEMENTS } }
  return {}
}

const fill = (name: string) => ({ color: { fixed: name } })
const CANVAS_ELEMENTS = [
  { type: 'rectangle', name: 'box', placement: { left: 10, top: 10, width: 120, height: 60 }, background: fill('blue'), border: { color: { fixed: 'red' }, width: 2 } },
  { type: 'ellipse', name: 'dot', placement: { left: 160, top: 10, width: 60, height: 60 }, background: fill('green') },
  { type: 'text', name: 'title', placement: { left: 10, top: 90, width: 120, height: 30 }, config: { text: { fixed: 'Orders' }, color: { fixed: 'orange' } } },
  { type: 'metric-value', name: 'value', placement: { left: 160, top: 90, width: 120, height: 30 }, config: { text: { field: 'web-a' } } },
]

const bare = (kind: string): Panel => {
  const options = needed(kind)
  return { kind, queries: queriesOf(kind), ...(Object.keys(options).length > 0 ? { options } : {}) }
}

// switches that hide a whole part: the full document keeps the part drawn and the other value is a change of its own
const KEEP = new Set(['legend.show', 'pie.legend', 'table.header', 'logs.labels', 'logs.details'])
// written by themselves only: the full table keeps every column, the numbers among them
const ALONE = new Set(['tableLayout.columns', 'table.footerFields'])
// a page smaller than the three rows there are
const PICKED: Record<string, number> = { 'table.page': 2 }

const TEXT_VALUES: Record<string, string> = { sortBy: 'max', width: '40%' }

/** Every value an option can be written with that is not what stands there when nothing is written, the first the one the full document takes. */
function valuesOf(def: OptionDef): unknown[] {
  if (def.type === 'bool') return [!def.fallback]
  if (def.type === 'choice') return (def.choices ?? []).filter((c) => c !== String(def.fallback)).map((c) => def.codes?.[c] ?? c)
  if (def.type === 'calc1') return (def.choices ?? ['max', 'mean', 'last']).filter((c) => c !== String(def.fallback)).map((c) => [c])
  if (def.type === 'calcs') return [['max', 'mean'], ...(def.choices ?? []).map((c) => [c])]
  if (def.type === 'nullsGap') return [true, 600_000]
  if (def.type === 'tri') return [true, false]
  if (def.type === 'names') return [['namespace'], ['pod', 'code']]
  if (def.type === 'text') return [TEXT_VALUES[def.path[def.path.length - 1]] ?? 'web-a']
  const picked = PICKED[def.id] ?? (def.id.includes('imit') || def.id.includes('Size') ? 2 : Math.max(def.min ?? 0, Math.min(def.max ?? 100, 3)))
  return [picked, ...(def.min === 0 ? [0] : []), ...(def.max !== undefined && def.max !== picked ? [def.max] : [])]
}

function written(panel: Panel, def: OptionDef, value: unknown): Panel {
  if (def.home === 'options') return { ...panel, options: writeAt(panel.options, def.path, value) }
  const ext = (panel.ext ?? {}) as Bag
  if (def.home === 'custom') return { ...panel, ext: { ...ext, [CUSTOM_KEY]: writeAt(ext[CUSTOM_KEY] as Bag | undefined, def.path, value) } }
  return { ...panel, ext: writeAt(ext, def.path, value) }
}

const THRESHOLDS = { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 100, color: 'state-warn' }, { value: 1000, color: 'state-crit' }] }
const MAPPINGS = [
  { type: 'value', options: { '0': { text: 'No record', color: 'state-warn', index: 0 }, '1': { text: 'Ready', color: 'state-ok', index: 1 } } },
  { type: 'range', options: { from: 5000, to: 1e12, result: { text: 'High', color: 'state-crit', index: 2 } } },
  { type: 'special', options: { match: 'null', result: { text: 'Gap', index: 3 } } },
]
const LINK = { title: 'Open', url: 'https://example.com/d?pod=${__field.labels.pod}&v=${__value.raw}&d=${__field.displayName}&l=${__field.labels}&all=${__values}', newTab: true }

const FIELD: [string, unknown][] = [
  ['unit', 'bytes'], ['decimals', 1], ['min', 0], ['max', 1000], ['thresholds', THRESHOLDS], ['links', [LINK]],
]
// each of these hides what the others draw, so it is a change of its own
const FIELD_ALONE: [string, string, unknown][] = [
  ['displayName', 'displayName', '${__field.labels.pod} x'], ['mappings', 'mappings', MAPPINGS], ['noValue', 'noValue', 'none'],
  ['color-fixed', 'color', { mode: 'fixed', token: 'state-info' }], ['color-thresholds', 'color', { mode: 'thresholds' }], ['color-scheme', 'color', { mode: 'continuous-GrYlRd' }],
  ['unit-percent', 'unit', 'percentunit'], ['unit-seconds', 'unit', 's'], ['unit-text', 'unit', 'widgets'], ['unit-si', 'unit', 'si:W'],
  ['thresholds-percentage', 'thresholds', { mode: 'percentage', steps: THRESHOLDS.steps }],
]

const OVERRIDE_VALUES: Record<(typeof OVERRIDE_KEYS)[number], unknown> = {
  unit: 's', decimals: 3, displayName: 'renamed', min: -100, max: 500, color: { mode: 'fixed', fixedColor: 'state-crit' }, 'custom.fillBelowTo': 'web-b',
  'custom.hideFrom': { viz: true, legend: false, tooltip: false }, 'custom.transform': 'negative-Y', links: [LINK], mappings: MAPPINGS, 'custom.hidden': true, 'custom.inspect': true,
}
const one = (key: string, value: unknown, name = 'web-a'): Override => ({ matcher: { kind: 'byName', value: name }, set: { [key]: value } })

// the options of the kinds the table has no row for, each value by itself (KindOptions.tsx, ListKindOptions.tsx, listKinds.ts)
const EXTRA: Record<string, [string[], unknown[]][]> = {
  heatmap: [[['rowsFrame', 'layout'], ['le', 'ge', 'unknown']], [['calculate'], [true]], [['color', 'scale'], ['linear']], [['yAxis', 'reverse'], [true]], [['legend', 'show'], [false]]],
  histogram: [[['bucketCount'], [10, 100]], [['combine'], [true]]],
  barchart: [[['reduceOptions', 'values'], [true]], [['orientation'], ['horizontal', 'vertical']], [['stacking'], ['normal', 'percent']], [['showValue'], ['always', 'never']], [['barWidth'], [0.5, 0.8]], [['reduceOptions', 'calcs'], [['max'], ['sum']]]],
  piechart: [[['pieType'], ['donut']], [['legend', 'showLegend'], [false]], [['displayLabels'], [['value'], ['percent'], ['value', 'percent']]], [['reduceOptions', 'calcs'], [['max'], ['sum']]]],
  alertlist: [[['maxItems'], [1]], [['status'], ['firing', 'stale', 'resolved', 'all']], [['alertName'], ['High']], [['severity'], ['critical']]],
  dashlist: [[['maxItems'], [1]], [['query'], ['Over']], [['tags'], [['shop']]], [['folder'], ['team-a']], [['includeVars'], [true]], [['keepTime'], [true]]],
  annolist: [[['limit'], [1]], [['onlyInTimeRange'], [true]], [['type'], ['Warning', 'Normal']], [['showRollouts'], [false]], [['navigateBefore'], ['1h']], [['navigateAfter'], ['1h']]],
  issues: [[['maxItems'], [1]], [['severity'], ['critical', 'warning', 'info']], [['namespace'], ['shop']]],
  geomap: [
    [['layers'], [[{ type: 'markers', location: { mode: 'coords', latitude: 'latitude', longitude: 'longitude' } }], [{ type: 'heatmap' }], [{ type: 'markers', location: { mode: 'lookup', lookup: 'country' } }]]],
    [['view'], [{ id: 'coords', lat: 36, lon: 128, zoom: 5 }]],
  ],
  nodeGraph: [[['errorsOnly'], [true]], [['colourBy'], ['latency']], [['failCritPercent'], [50]], [['latencyCritMs'], [100]], [['unit'], ['service', 'namespace']], [['expected'], [['5xx']]], [['maxNodes'], [2]]],
}

// the kinds that draw none of the field's settings or overrides while they have something to list
const NO_FIELD = new Set(['text', 'traces', 'nativehistogram', 'alertlist', 'dashlist', 'annolist', 'issues', 'nodeGraph', 'slo'])
// the kinds whose drawing reads no series
const NO_SERIES = new Set(['text', 'traces', 'logs', 'alertlist', 'dashlist', 'annolist', 'issues', 'nodeGraph', 'nativehistogram'])

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A kind's documents. `keptFull` is the full document already kept, which a new option is written onto. */
function docsOfKind(kind: string, keptFull?: Panel): LookDoc[] {
  // a trend panel also reads custom keys its editor has no row for (the threshold lines of an imported panel), so it gets the time series' too
  const defs = OPTION_DEFS.filter((d) => (d.kinds as string[]).includes(kind) || (kind === 'trend' && d.home === 'custom' && (d.kinds as string[]).includes('timeseries')))
  const absent = bare(kind)
  let full: Panel = { ...absent, fieldDefaults: Object.fromEntries(FIELD), overrides: [{ matcher: { kind: 'byName', value: 'web-b' }, set: { unit: 's', decimals: 2, displayName: 'second', color: { mode: 'fixed', token: 'state-info' }, links: [LINK], 'custom.inspect': true } }] }
  const changes: [string, (p: Panel) => Panel][] = []
  const writes = (def: OptionDef) => !KEEP.has(def.id) && !ALONE.has(def.id)
  if (keptFull) full = keptFull
  else for (const def of defs) if (writes(def) && valuesOf(def).length > 0) full = written(full, def, valuesOf(def)[0])
  for (const def of defs) {
    const values = valuesOf(def)
    if (values.length === 0) continue
    for (const value of values) {
      // what the full document already writes is no change of it
      if (same(written(full, def, value), full)) continue
      changes.push([`${def.id}=${JSON.stringify(value)}`, (p) => written(p, def, value)])
    }
    // the option left out of the full document: what an absent key draws with everything else written
    if (writes(def) && !same(written(full, def, undefined), full)) changes.push([`without ${def.id}`, (p) => written(p, def, undefined)])
  }
  for (const spec of KIND_OPTIONS[kind] ?? []) {
    const set = (value: unknown) => (p: Panel): Panel => ({ ...p, options: (spec.set as (o: Bag, v: unknown) => Bag)(p.options ?? {}, value) })
    const values: unknown[] = spec.type === 'toggle' ? [!spec.get({})] : spec.type === 'choice' ? spec.choices.map((c) => c.value).filter((v) => v !== spec.get({})) : ['web-a']
    for (const value of values) changes.push([`${spec.id}=${JSON.stringify(value)}`, set(value)])
  }
  for (const [path, values] of EXTRA[kind] ?? []) {
    for (const value of values) changes.push([`${path.join('.')}=${JSON.stringify(value)}`, (p) => ({ ...p, options: writeAt(p.options, path, value) })])
  }
  if (!NO_FIELD.has(kind)) {
    for (const [name, key, value] of FIELD_ALONE) changes.push([`field ${name}`, (p) => ({ ...p, fieldDefaults: { ...p.fieldDefaults, [key]: value } })])
    for (const key of OVERRIDE_KEYS) changes.push([`override ${key}`, (p) => ({ ...p, overrides: [...(p.overrides ?? []), one(key, OVERRIDE_VALUES[key])] })])
  }

  const out: LookDoc[] = [{ name: 'absent', panel: absent }]
  // what an absent key draws beside values that need it (a unit, thresholds, mappings)
  out.push({ name: 'absent, field set', panel: { ...absent, fieldDefaults: { ...Object.fromEntries(FIELD), mappings: MAPPINGS } } })
  out.push({ name: 'full', panel: full })
  for (const [name, change] of changes) out.push({ name, panel: change(full), against: 'full' })
  out.push(...drawn(kind, absent, full))
  return out
}

// what needs more than a panel: series that end in no value, many of them, a long range, what a press opens, the
// dashboard's annotations
function drawn(kind: string, absent: Panel, full: Panel): LookDoc[] {
  const field = (p: Panel, set: Bag): Panel => ({ ...p, fieldDefaults: { ...p.fieldDefaults, ...set } })
  const out: LookDoc[] = NO_SERIES.has(kind) ? [] : [
    { name: 'no value', panel: absent, draw: { data: 'nulls' } },
    { name: 'no value, noValue', panel: field(absent, { noValue: 'nothing' }), against: 'no value', draw: { data: 'nulls' } },
    { name: 'no value, full', panel: full, against: 'full', draw: { data: 'nulls' } },
  ]
  if (kind === 'trend') out.push({ name: 'mappings on their own range', panel: field(absent, { mappings: MAPPINGS }) })
  if (kind === 'barchart') {
    const each = { ...absent, options: writeAt(absent.options, ['reduceOptions', 'values'], true) }
    out.push({ name: 'many bars', panel: absent, draw: { data: 'many' } }, { name: 'many bars, full', panel: full, against: 'full', draw: { data: 'many' } })
    out.push({ name: 'each value', panel: each }, { name: 'each value, many', panel: each, draw: { data: 'many' } })
  }
  if (kind === 'status-history' || kind === 'state-timeline') out.push({ name: 'long range', panel: absent, draw: { data: 'long' } })
  if (kind === 'timeseries' || kind === 'candlestick') out.push({ name: 'annotations', panel: absent, draw: { annotations: true } })
  if (kind === 'timeseries' || kind === 'trend') {
    for (const width of [0, 1, 5]) out.push({ name: `line width ${width}`, panel: { ...absent, ext: { [CUSTOM_KEY]: { lineWidth: width } } } })
  }
  const linked = field(absent, { links: [LINK] })
  if (kind === 'timeseries') out.push({ name: 'value menu', panel: linked, draw: { menus: true, press: 'plot' } })
  if (kind === 'state-timeline') out.push({ name: 'value menu', panel: linked, draw: { menus: true, press: 'state-span' } })
  if (kind === 'logs') {
    out.push({ name: 'line details', panel: absent, draw: { press: 'logs-panel-open' } })
    out.push({ name: 'line details, full', panel: full, against: 'full', draw: { press: 'logs-panel-open' } })
    const with_ = (p: Panel, options: Bag): Panel => ({ ...p, options: { ...p.options, ...options } })
    const data = { data: 'labelled' } as const
    out.push({ name: 'labelled', panel: absent, draw: data })
    out.push({ name: 'labelled, full', panel: full, against: 'full', draw: data })
    out.push({ name: 'labelled, line details', panel: absent, against: 'labelled', draw: { ...data, press: 'logs-panel-open' } })
    out.push({ name: 'labelled, line fields', panel: absent, against: 'labelled', draw: { ...data, press: ['logs-panel-open', 'logs-drawer-tab-fields'] } })
    const variants: [string, Bag][] = [
      ['showLevel false', { showLevel: false }],
      ['showControls false', { showControls: false }],
      ['allowDownload false', { allowDownload: false }],
      ['labels', { showLabels: true }],
      ['labels not shared', { showLabels: true, 'kubeast.draw': { labels: 'unique' } }],
      ['labels not shared, common above', { showLabels: true, showCommonLabels: true, 'kubeast.draw': { labels: 'unique' } }],
      ['columns of labels', { displayedFields: ['app', 'code'] }],
      ['columns only', { displayedFields: ['app', 'code'], 'kubeast.draw': { fieldsOnly: true } }],
      ['repeats', { dedupStrategy: 'exact' }],
      ['repeats by the documented rule', { dedupStrategy: 'exact', 'kubeast.draw': { dedup: 'grafana' } }],
      ['repeats by signature, documented rule', { dedupStrategy: 'signature', 'kubeast.draw': { dedup: 'grafana' } }],
    ]
    for (const [name, options] of variants) out.push({ name: `labelled, ${name}`, panel: with_(absent, options), against: 'labelled', draw: data })
    out.push({ name: 'showLevel true over showLogLevel false', panel: with_(full, { showLevel: true }), against: 'full' })
    out.push({ name: 'showControls false, full', panel: with_(full, { showControls: false }), against: 'full' })
  }
  return out
}

// the panels whose kind was changed in the editor: what the earlier kind wrote stays in the document
function changedKinds(kinds: Record<string, LookDoc[]>): LookDoc[] {
  const series = kinds.timeseries.find((d) => d.name === 'full')!.panel
  const table = kinds.table.find((d) => d.name === 'full')!.panel
  return [
    ...['barchart', 'histogram', 'trend', 'heatmap'].map((kind) => ({ name: `timeseries to ${kind}`, panel: { ...series, kind } })),
    { name: 'table with mappings to timeseries', panel: { ...table, kind: 'timeseries', queries: queriesOf('timeseries'), overrides: [one('mappings', MAPPINGS)] } },
    { name: 'table without header to timeseries', panel: { ...table, kind: 'timeseries', queries: queriesOf('timeseries') } },
  ]
}

// the date, duration and clock units, and the value texts of a legend and a tooltip
function unitDocs(): LookDoc[] {
  const of = (kind: string, unit: string, more: Partial<Panel> = {}): Panel => ({ ...bare(kind), fieldDefaults: { unit }, ...more })
  const legend = { options: { legend: { displayMode: 'table', calcs: ['lastNotNull', 'max'] } } }
  const stamps = { data: 'stamps' as const }
  return [
    { name: 'stat date', panel: of('stat', 'dateTimeAsIso'), draw: stamps },
    { name: 'stat from now', panel: of('stat', 'dateTimeFromNow'), draw: stamps },
    { name: 'table date', panel: of('table', 'dateTimeAsUS'), draw: stamps },
    { name: 'table time format', panel: of('table', 'time:MMM D, YYYY h:mm A'), draw: stamps },
    { name: 'table durations', panel: of('table', 'dthms') },
    { name: 'table clock', panel: of('table', 'clocks') },
    { name: 'bar gauge duration', panel: of('bargauge', 'dtdurations') },
    { name: 'time series date', panel: of('timeseries', 'dateTimeAsIso', legend), draw: stamps },
    { name: 'time series from now', panel: of('timeseries', 'dateTimeFromNow', legend), draw: stamps },
    { name: 'time series mapped, no value', panel: of('timeseries', 'none', { ...legend, fieldDefaults: { mappings: MAPPINGS, noValue: 'nothing' } }), draw: { data: 'nulls' } },
    { name: 'trend duration, mapped', panel: of('trend', 'dtdhms', { fieldDefaults: { unit: 'dtdhms', mappings: MAPPINGS, noValue: 'nothing' } }), draw: { data: 'nulls' } },
  ]
}

interface StoredDashboard { spec: { panels: Record<string, Panel> } }

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as unknown

/** Every document, by the baseline file it is kept in. Paths are from frontend/, where vitest runs. */
export function allDocuments(keptFulls: Record<string, Panel> = {}): Record<string, LookDoc[]> {
  const out: Record<string, LookDoc[]> = {}
  for (const kind of Object.keys(PANEL_BODIES)) out[kind] = docsOfKind(kind, keptFulls[kind])
  out['changed-kind'] = changedKinds(out)
  const ai = read(AI_KEYS) as StoredDashboard
  out['ai-keys'] = Object.entries(ai.spec.panels).map(([name, panel]) => ({ name, panel }))
  for (const file of readdirSync(DASHBOARDS).filter((f) => f.endsWith('.stored.json')).sort()) {
    const stored = read(join(DASHBOARDS, file)) as StoredDashboard
    out[`stored-${file.replace('.stored.json', '')}`] = Object.keys(stored.spec.panels).sort().map((name) => ({ name, panel: stored.spec.panels[name] }))
  }
  out.units = unitDocs()
  return out
}
