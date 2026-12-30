import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { applyPanelForm, panelForm, type PanelForm } from './edit/draft'
import { KIND_OPTIONS } from './edit/panel/optionSpecs'
import { OPTION_DEFS, withOption, writeOption } from './edit/panel/optionTable'
import type { Panel } from './model'
import { PANEL_BODIES } from './panels/bodies'
import { otherDataOf } from './panels/common'

// What a new import writes into a panel, as the screens meet it. read_options.json is the dashboards service's list of
// the option keys each kind reads: the import report names the others, and Go's tests read the same file.

const DIR = resolve(process.cwd(), 'src/modules/dashboards')
const read = JSON.parse(readFileSync(resolve(process.cwd(), '../services/dashboards-service-go/internal/importer/grafana/read_options.json'), 'utf8')) as Record<string, string[]>

// Where the screens read a panel's options, and for which kinds: `file#function`. A function that reads them and is not
// here fails the test, as a key it reads that the list of a kind lacks does.
const CHARTS = ['timeseries', 'trend', 'xychart', 'candlestick', 'histogram', 'barchart', 'piechart']
const VALUES = ['stat', 'gauge', 'bargauge', 'piechart']
const READERS: Record<string, string[] | Record<string, string[]>> = {
  'drawnPanel.ts#unitsOf': { yAxis: ['heatmap'], cellValues: ['heatmap'] },
  'PanelFrame.tsx#clustersAdded': { calculate: ['heatmap'], combine: ['histogram'] },
  'PanelFrame.tsx#panelNotes': ['stat', 'gauge', 'bargauge'],
  'logview/lineView.ts#logOptionsOf': ['logs'],
  'panelState.ts#panelShown': ['timeseries'],
  'panels/BarChartPanel.tsx#BarChartBody': ['barchart'],
  'panels/BarGaugePanel.tsx#BarGaugeBody': ['bargauge'],
  'panels/GaugePanel.tsx#GaugeBody': ['gauge'],
  'panels/HeatmapPanel.tsx#HeatmapBody': ['heatmap'],
  'panels/LogsPanel.tsx#LogsPanel': ['logs'],
  'panels/PieChartPanel.tsx#PieBody': ['piechart'],
  'panels/StatPanel.tsx#StatBody': ['stat'],
  'panels/TextPanel.tsx#TextPanel': ['text'],
  'panels/TimeseriesPanel.tsx#TimeseriesBody': ['timeseries'],
  'panels/annoWindow.ts#annoWindow': ['annolist'],
  'panels/canvas.ts#readCanvas': ['canvas'],
  'panels/listKinds.ts#dashSections': ['dashlist'],
  'panels/listKinds.ts#noteListOptions': ['annolist'],
  'panels/table.ts#savedSortsOf': ['table'],
  'panels/chartMenus.ts#histogramFrame': ['histogram'],
  'panels/common.ts#codeLanguageOf': ['text'],
  'panels/common.ts#calcOf': VALUES,
  'panels/dashListLink.ts#dashLinkOptions': ['dashlist'],
  'panels/datagrid.ts#selectedSeries': ['datagrid'],
  'panels/distribution.ts#rowsLayoutOf': ['heatmap'],
  'panels/distribution.ts#isLeBuckets': ['heatmap'],
  'panels/distribution.ts#calculated': ['heatmap'],
  'panels/distribution.ts#heatmapGrid': ['heatmap'],
  'panels/distribution.ts#tipModeOf': ['histogram', 'barchart', 'piechart', 'heatmap', 'candlestick'],
  'panels/distribution.ts#heatTipOf': ['heatmap'],
  'panels/distribution.ts#heatAxisOf': ['heatmap'],
  'panels/distribution.ts#heatColorOf': ['heatmap'],
  'panels/distribution.ts#histogramOf': ['histogram'],
  'panels/distribution.ts#histLookOf': ['histogram'],
  'panels/distribution.ts#heatLegendOf': ['heatmap'],
  'panels/distribution.ts#barItemsOf': ['barchart'],
  'panels/distribution.ts#stackingOf': ['barchart'],
  'panels/distribution.ts#unsupportedBarOptions': ['barchart'],
  'panels/distribution.ts#barLookOf': ['barchart'],
  'panels/distribution.ts#barModelBase': ['barchart'],
  'panels/distribution.ts#orientationOf': ['barchart'],
  'panels/distribution.ts#slicesOf': ['piechart'],
  'panels/distribution.ts#pieTotalOf': ['piechart'],
  'panels/distribution.ts#pieLabelsOf': ['piechart'],
  'panels/distribution.ts#pieLegendValuesOf': ['piechart'],
  'panels/geomap/geomap.ts#layerOf': ['geomap'],
  'panels/geomap/geomap.ts#viewOf': ['geomap'],
  'panels/geomap/geomap.ts#viewPlace': ['geomap'],
  'panels/geomap/geomap.ts#layersOf': ['geomap'],
  'panels/GeomapPanel.tsx#GeomapBody': ['geomap'],
  'panels/legendLayout.ts#legendLayoutOf': CHARTS,
  'panels/numberLook.ts#textSizes': ['stat', 'gauge', 'bargauge', 'barchart'],
  'panels/distribution.ts#tipRows': ['barchart', 'piechart', 'histogram', 'candlestick'],
  'panels/listKinds.ts#alertListOptions': ['alertlist'],
  'panels/listKinds.ts#dashListOptions': ['dashlist'],
  'panels/listKinds.ts#annoListOptions': ['annolist'],
  'panels/listKinds.ts#issuesOptions': ['issues'],
  'panels/listKinds.ts#nodeGraphOptions': ['nodeGraph'],
  'panels/slo.ts#sloOptions': ['slo'],
  'panels/states.ts#lookOf': { alignValue: ['state-timeline'], colWidth: ['status-history'], legend: ['state-timeline', 'status-history'], tooltip: ['state-timeline', 'status-history'], mergeValues: ['state-timeline'], perPage: ['state-timeline', 'status-history'], rowHeight: ['state-timeline', 'status-history'], showValue: ['state-timeline', 'status-history'] },
  'panels/table.ts#tableOptionsOf': ['table'],
  'panels/table.ts#footerSpecOf': ['table'],
  'panels/tableLayout.ts#tableLayoutOf': ['table'],
  'panels/tableLayout.ts#frozenCountOf': ['table'],
  'panels/tableLayout.ts#pageFitsHeight': ['table'],
  'panels/timeseries.ts#legendOf': CHARTS,
  'panels/timeseries.ts#tooltipOf': ['timeseries', 'trend', 'xychart', 'candlestick'],
  'panels/timeseries.ts#zonesOf': ['timeseries'],
  'panels/timeseries.ts#writtenSortOf': ['trend'],
  'panels/valueOptions.ts#reduceOptionsOf': [...VALUES, 'barchart'],
  'panels/valueOptions.ts#gaugeFlagsOf': ['gauge'],
  'panels/valueOptions.ts#barGaugeFlagsOf': ['bargauge'],
  'panels/valueOptions.ts#statFlagsOf': ['stat'],
  'panels/xy.ts#xFieldOf': { xField: ['trend'], series: ['xychart'], dims: ['xychart'] },
  'panels/xy.ts#manualEntries': ['xychart'],
  'panels/xy.ts#roleFrames': ['candlestick'],
  'panels/xy.ts#candleLook': ['candlestick'],
  'traces/spanFilters.ts#waterfallStart': ['traces'],
}
// Names the scan takes for an option that are none (another `o` in the function), and the two the bar chart reads only to say it ignores them.
const NOT_OPTIONS: Record<string, string[]> = {
  'panels/BarChartPanel.tsx#BarChartBody': ['s'],
  'panels/PieChartPanel.tsx#PieBody': ['field', 'name', 'percent', 'value'],
  'panels/distribution.ts#unsupportedBarOptions': ['barRadius', 'colorByField'],
}

// Calls another function of the same name (a transformation's options), or reads only Kubeast's own switches (kubeast.draw).
const NOT_PANEL = ['ai/useAssist.ts#useAssist', 'panels/common.ts#drawOf']

// The editor, Explore and the transformations (whose `options` are their own) are not where a panel draws.
const SKIPPED = ['edit', 'explore', 'transforms', 'savedLook', 'locales']
const files = (dir: string, at = ''): string[] => readdirSync(resolve(dir, at), { withFileTypes: true }).flatMap((e) => {
  if (e.isDirectory()) return SKIPPED.includes(e.name) ? [] : files(dir, `${at}${e.name}/`)
  return /\.tsx?$/.test(e.name) && !e.name.includes('.test.') ? [`${at}${e.name}`] : []
})

const CALL = String.raw`optionsOf\((?:[^()]|\([^()]*\))*\)`

/** The option keys each top-level declaration of the screens reads, by `file#name`. */
function optionReads(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const file of files(DIR)) {
    for (const block of readFileSync(resolve(DIR, file), 'utf8').split(/\n(?=(?:export |async )*(?:default )?(?:function|const|interface|type|class) )/)) {
      if (!/optionsOf\(|panel\.options|\boptions\?\.|\(o: (?:Record<string, unknown>|Opts|Bag)/.test(block)) continue
      const name = /(?:^|\n)(?:export |async )*(?:default )?(?:function|const|interface|type|class) (\w+)/.exec(block)?.[1] ?? '?'
      const found = (re: string) => [...block.matchAll(new RegExp(re, 'g'))].map((m) => m[1])
      const aliases = new Set([
        ...found(String.raw`\b(?:const|let) (\w+) = (?:${CALL}|\(?panel\.options \?\? \{\}\)?(?: as [^\n]*)?)\n`),
        ...found(String.raw`\b(o): (?:Record<string, unknown>|Opts|Bag)`),
        ...(/\boptions\?\./.test(block) ? ['options'] : []),
      ])
      const keys = new Set([
        ...found(String.raw`${CALL}\??\.(\w+)`),
        ...found(String.raw`panel\.options(?: as [^)]*\))?\??\.(\w+)`),
        ...[...aliases].flatMap((a) => found(String.raw`(?<![.\w])${a}\??\.(\w+)`)),
      ])
      // a function that calls optionsOf but shows no key reads them in a way this scan cannot follow
      if (NOT_PANEL.includes(`${file}#${name}`)) continue
      if (keys.size > 0 || /(?<!function )\boptionsOf\(/.test(block)) out.set(`${file}#${name}`, [...keys])
    }
  }
  return out
}

describe('the option keys the import report takes as read', () => {
  it('lists every kind that has a body', () => {
    expect(Object.keys(read).sort()).toEqual(Object.keys(PANEL_BODIES).sort())
  })

  it('holds every key a screen reads, for each kind it reads it for', () => {
    const reads = optionReads()
    expect([...reads.keys()].sort()).toEqual(Object.keys(READERS).sort())
    const missing: string[] = []
    for (const [reader, keys] of reads) {
      if (keys.length === 0) missing.push(`no key found in ${reader}`)
      const kinds = READERS[reader] ?? []
      for (const key of keys) {
        if (key === 'kubeast' || NOT_OPTIONS[reader]?.includes(key)) continue
        for (const kind of Array.isArray(kinds) ? kinds : kinds[key] ?? []) if (!read[kind]?.includes(key)) missing.push(`${kind} ${key} (${reader})`)
        if (!Array.isArray(kinds) && !kinds[key]) missing.push(`no kind named for ${key} (${reader})`)
      }
    }
    expect(missing).toEqual([])
  })

  it('holds every option the editor writes for the kind', () => {
    for (const def of OPTION_DEFS) {
      if (def.home !== 'options' || def.path[0] === 'kubeast.draw') continue
      for (const kind of def.kinds as string[]) expect(read[kind], `${kind} ${def.id}`).toContain(def.path[0])
    }
    for (const [kind, specs] of Object.entries(KIND_OPTIONS)) {
      for (const spec of specs) {
        const written = spec.type === 'toggle' ? [spec.set({}, false), spec.set({}, true)] : spec.type === 'choice' ? spec.choices.map((c) => spec.set({}, c.value)) : [spec.set({}, 'a')]
        for (const key of written.flatMap((o) => Object.keys(o))) expect(read[kind], `${kind} ${spec.id}`).toContain(key)
      }
    }
  })
})

describe('a written default the person turns back off', () => {
  const panel: Panel = {
    kind: 'logs',
    options: { showControls: false, syntaxHighlighting: true },
    ext: { 'kubeast.filled': [
      { path: '/options/showControls', value: false, why: 'filled' },
      { path: '/options/syntaxHighlighting', value: true, why: 'filled' },
    ] },
  }
  const turn = (p: Panel, id: string, value: unknown) => {
    const form = panelForm(p)
    return applyPanelForm(p, { ...form, ...withOption(form, OPTION_DEFS.find((d) => d.id === id)!, value) })
  }

  it('is written as the default rather than left out', () => {
    expect(turn(panel, 'logs.controls', undefined).options).toEqual({ showControls: true, syntaxHighlighting: true })
    expect(turn(panel, 'logs.highlight', undefined).options).toEqual({ showControls: false, syntaxHighlighting: false })
  })

  it('holds for a switch inside kubeast.draw and for a choice', () => {
    const p: Panel = {
      kind: 'logs',
      options: { showLabels: true, detailsMode: 'inline', 'kubeast.draw': { labels: 'unique' } },
      ext: { 'kubeast.filled': [{ path: '/options/kubeast.draw/labels', value: 'unique', why: 'filled' }, { path: '/options/detailsMode', value: 'inline', why: 'filled' }] },
    }
    expect(turn(p, 'logs.streamLabels', undefined).options).toMatchObject({ 'kubeast.draw': { labels: 'fixed' } })
    expect(turn(p, 'logs.detailsMode', undefined).options).toMatchObject({ detailsMode: 'sidebar' })
  })

  it('turns the written formatting off with the line wrap switch, and leaves it on when turned on again', () => {
    const p: Panel = { kind: 'logs', options: { wrapLogMessage: true, prettifyLogMessage: true }, ext: { 'kubeast.filled': [{ path: '/options/prettifyLogMessage', value: true, why: 'filled' }] } }
    const flip = (form: PanelForm, id: string, value: unknown) => ({ ...form, ...writeOption(form, OPTION_DEFS.find((d) => d.id === id)!, value) })
    const off = flip(panelForm(p), 'logs.wrap', undefined)
    expect(applyPanelForm(p, off).options).toEqual({ prettifyLogMessage: false })
    expect(applyPanelForm(p, flip(off, 'logs.prettify', true)).options).toEqual({ prettifyLogMessage: true })
  })

  it('stays left out in a panel nothing was written into', () => {
    const { ext: _ext, ...own } = panel
    expect(turn(own, 'logs.controls', undefined).options).toEqual({ syntaxHighlighting: true })
  })
})

describe('a panel that shows other data', () => {
  it('is told only where it came from Grafana', () => {
    expect(otherDataOf({ kind: 'alertlist', ext: { pluginVersion: '13.2.4' } })).toBe('alertlist')
    expect(otherDataOf({ kind: 'alertlist' })).toBeUndefined()
    expect(otherDataOf({ kind: 'stat', ext: { pluginVersion: '13.2.4' } })).toBeUndefined()
  })
})
