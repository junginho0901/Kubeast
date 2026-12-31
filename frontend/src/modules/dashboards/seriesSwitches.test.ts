import { describe, expect, it } from 'vitest'

import { applyPanelForm, panelForm } from './edit/draft'
import { OPTION_DEFS, writeOption } from './edit/panel/optionTable'
import type { Panel } from './model'
import { axisWord, seriesText } from './panels/common'
import { drawThresholdBands } from './panels/seriesDraw'
import { lineWidthOf } from './panels/timeseries'

const mappings = [{ type: 'value', options: { '1': { text: 'up' } } }, { type: 'range', options: { from: 2, to: 9, result: { text: 'many' } } }]

describe('the time series switches and widths', () => {
  it('draws no line at width 0, 1.5 under 1.5, and the written width up to 10', () => {
    expect([undefined, 0, 1, 1.8, 5, 40].map(lineWidthOf)).toEqual([1.5, 0, 1.5, 1.8, 5, 10])
  })

  it('writes mapped words in a legend and a tooltip, and on the axis for a value mapping only', () => {
    expect([1, 3, 12].map((v) => seriesText(v, { mappings }))).toEqual(['up', 'many', '12'])
    expect(seriesText(null, { noValue: 'none' })).toBe('none')
    expect([axisWord(1, mappings), axisWord(3, mappings)]).toEqual(['up', undefined])
  })

  it('dashes a threshold line unless it is asked solid', () => {
    const dashes: number[][] = []
    const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, stroke() {}, fillRect() {}, setLineDash: (d: number[]) => { dashes.push(d) }, fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1 }
    for (const solid of [false, true]) drawThresholdBands({ ctx, bbox: { left: 0, top: 0, width: 10, height: 10 } }, [{ from: 5, to: null, token: 'state-crit' }], 'line', () => 5, () => 'red', 1, solid)
    expect(dashes).toEqual([[6, 4], []])
  })

  it('writes the default of a draw setting the import wrote and the person cleared', () => {
    const p: Panel = { kind: 'state-timeline', ext: { 'fieldConfig.defaults.custom': { fillOpacity: 70 }, 'kubeast.filled': [{ path: '/ext/fieldConfig.defaults.custom/fillOpacity', value: 70, why: 'filled' }] } }
    const form = panelForm(p)
    const cleared = { ...form, ...writeOption(form, OPTION_DEFS.find((d) => d.id === 'state.fill')!, undefined) }
    expect(applyPanelForm(p, cleared).ext?.['fieldConfig.defaults.custom']).toEqual({ fillOpacity: 40 })
  })
})
