import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

import { applyPanelForm, panelForm } from './edit/draft'
import { OPTION_DEFS, writeOption } from './edit/panel/optionTable'
import type { Panel } from './model'
import { fieldFor, type PanelResult } from './panels/common'
import StateTimelinePanel from './panels/StateTimelinePanel'
import StatusHistoryPanel from './panels/StatusHistoryPanel'
import * as states from './panels/states'
import { axisGroupsOf, plotOptions, type Custom, type PlotArgs } from './panels/timeseries'
import type { Frame } from './queries'

vi.mock('./panels/states', async (original) => {
  const real = await original<typeof import('./panels/states')>()
  return { ...real, allAt: vi.fn(real.allAt) }
})

const frame = (name: string, times: number[], values: (number | null)[]): Frame => ({ refId: 'A', name, labels: {}, times, values, step: 60 }) as Frame
const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const steps = { mode: 'absolute' as const, steps: [{ value: null, color: 'state-ok' }, { value: 5, color: 'state-crit' }] }

/** The plot's options for the panel's two series. */
function optionsFor(panel: Panel, custom: Custom, more: Partial<PlotArgs> = {}) {
  const fields = [frame('a', [0], [1]), frame('b', [0], [9])].map((f, i) => fieldFor(panel, f, i))
  return plotOptions({
    width: 100, height: 100, fields, colors: ['red', 'blue'], fills: ['red-fill', 'blue-fill'], axis: 'a', grid: 'g', custom, hidden: new Set(), forced: false,
    fromSec: 0, toSec: 60, colourOf: (token) => token, colouring: panel.fieldDefaults?.color?.mode, ...more,
  })
}

/** The colour stops a series' stroke or fill puts down the plot; a plain colour as it is. */
function drawn(paint: unknown): string[] | string {
  if (typeof paint !== 'function') return paint as string
  const stops: string[] = []
  const u = { bbox: { top: 0, height: 10 }, data: [[0], [1], [9]], valToPos: (v: number) => v, ctx: { createLinearGradient: () => ({ addColorStop: (_at: number, colour: string) => stops.push(colour) }) } }
  const out = (paint as (u: unknown, i: number) => unknown)(u, 1)
  return typeof out === 'string' ? out : stops
}

describe('the colour bands of a series', () => {
  const panel = (mode?: string): Panel => ({ kind: 'timeseries', fieldDefaults: { thresholds: steps, ...(mode ? { color: { mode } } : {}) } })

  it('draws them only where the colour mode is thresholds', () => {
    for (const mode of [undefined, 'palette-classic', 'fixed']) expect(drawn(optionsFor(panel(mode), { gradientMode: 'scheme' }).series[1].stroke)).toBe('red')
    expect(drawn(optionsFor(panel('thresholds'), { gradientMode: 'scheme' }).series[1].stroke)).toContain('state-crit')
  })

  it('fills them at the written opacity', () => {
    const fill = drawn(optionsFor(panel('thresholds'), { gradientMode: 'scheme', fillOpacity: 55 }).series[1].fill)
    expect(fill).toContain('color-mix(in srgb, state-ok 55%, transparent)')
  })
})

describe('the axes of an import', () => {
  const by = (set: Record<string, unknown>): Panel => ({ kind: 'timeseries', overrides: [{ matcher: { kind: 'byName', value: 'b' }, set }] })
  const groups = (panel: Panel, custom: Custom = {}) => axisGroupsOf([frame('a', [0], [1]), frame('b', [0], [9])].map((f, i) => fieldFor(panel, f, i)), custom)

  it('keeps one axis for no scale and a linear one, and another for a different scale', () => {
    expect(groups(by({ 'custom.scaleDistribution': { type: 'linear' } }))).toHaveLength(1)
    expect(groups(by({ 'custom.scaleDistribution': { type: 'log', log: 10 } }), { scaleDistribution: { type: 'log' } })).toHaveLength(1)
    expect(groups(by({ 'custom.scaleDistribution': { type: 'log' } }))).toHaveLength(2)
  })

  it('takes a soft minimum any series of the axis is given', () => {
    expect(groups(by({ 'custom.axisSoftMin': -5 }))[0].custom.axisSoftMin).toBe(-5)
  })

  it('widens the axis of the series that draws the thresholds, not the first', () => {
    const opts = optionsFor(by({ unit: 'bytes' }), {}, { thresholdLayer: { shown: 'line', member: 1, bands: [{ from: 100, to: null, token: 'state-crit' }], colour: (t) => t } })
    expect((opts.scales?.y2 as { range?: unknown }).range).toBeTypeOf('function')
    expect((opts.scales?.y as { range?: unknown }).range).toBeUndefined()
  })
})

describe('the state panels', () => {
  const rows = [frame('a', [0, 60], [1, 0]), frame('b', [0, 60], [0, 1])]

  it('builds no all-rows hover text while it renders, as a moving shared cursor renders it', () => {
    for (const [kind, Panel] of [['state-timeline', StateTimelinePanel], ['status-history', StatusHistoryPanel]] as const) {
      renderToStaticMarkup(createElement(Panel, { panel: { kind, options: { tooltip: { mode: 'multi' } } }, title: '', result: result(rows), fromMs: 0, toMs: 120_000 }))
    }
    expect(states.allAt).not.toHaveBeenCalled()
    const element = { title: '' }
    states.titleOnEnter(() => states.allAt([{ name: 'b', text: 'y' }, { name: 'c', text: '' }, { name: 'a', text: 'x' }], 'asc'))({ currentTarget: element })
    expect(element.title).toBe('a: x\nb: y')
  })

  it('cuts a span at a hole longer than insertNulls', () => {
    const spans = (insertNulls?: number) => states.stateRows({ kind: 'state-timeline', ext: { 'fieldConfig.defaults.custom': { insertNulls, spanNulls: true } } }, [frame('a', [0, 600], [1, 1])], 0, 660_000, true).rows[0].spans.length
    expect([spans(), spans(120_000)]).toEqual([1, 2])
  })
})

describe('what a save keeps', () => {
  const filled = (path: string, value: unknown) => ({ 'kubeast.filled': [{ path, value, why: 'filled' }] })

  it('keeps a written 70 when only the title is edited', () => {
    const p: Panel = { kind: 'state-timeline', ext: { 'fieldConfig.defaults.custom': { fillOpacity: 70 }, ...filled('/ext/fieldConfig.defaults.custom/fillOpacity', 70) } }
    expect(applyPanelForm(p, { ...panelForm(p), title: 'new' }).ext?.['fieldConfig.defaults.custom']).toEqual({ fillOpacity: 70 })
  })

  it('writes the default of a switch the import wrote and the person set back', () => {
    const p: Panel = { kind: 'timeseries', options: { 'kubeast.draw': { thresholdLine: 'solid' } }, ext: filled('/options/kubeast.draw/thresholdLine', 'solid') }
    const form = panelForm(p)
    const back = { ...form, ...writeOption(form, OPTION_DEFS.find((d) => d.id === 'draw.thresholdLine')!, 'dashed') }
    expect(applyPanelForm(p, back).options?.['kubeast.draw']).toEqual({ thresholdLine: 'dashed' })
  })
})
