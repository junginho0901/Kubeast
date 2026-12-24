import { describe, expect, it } from 'vitest'

import type { Panel } from './model'
import { allLegends, legendOfPanelTo, legendsTo, quickOffered, quickValue, withQuick } from './quickView'

// "p l" and "d l" show or hide the legend of every kind that draws one, not only the time series; the stack, axis and
// tooltip toggles stay the time series' own.

const KINDS = ['timeseries', 'barchart', 'piechart', 'histogram', 'trend', 'xychart', 'candlestick', 'state-timeline', 'status-history'] as const
const panel = (kind: string, extra: Partial<Panel> = {}): Panel => ({ kind, title: kind, ...extra } as Panel)

describe.each(KINDS)('the legend toggle of a %s panel', (kind) => {
  it('turns the legend over on "p l" and back on the second press', () => {
    const p = panel(kind)
    const once = legendOfPanelTo({ a: p }, {}, 'a')
    expect(once).toEqual({ a: { legend: false } })
    expect(legendOfPanelTo({ a: p }, once as Record<string, never>, 'a')).toEqual({ a: { legend: true } })
  })

  it('draws the panel with the legend as asked and leaves the panel it was given as it was', () => {
    const p = panel(kind, { options: { legend: { showLegend: true, placement: 'right' } } })
    const before = JSON.stringify(p)
    const hidden = withQuick(p, { legend: false })
    expect(hidden.options).toEqual({ legend: { showLegend: false, placement: 'right' } })
    expect(JSON.stringify(p)).toBe(before)
    expect(withQuick(hidden, { legend: true }).options).toEqual({ legend: { showLegend: true, placement: 'right' } })
    expect(withQuick(p, { legend: true })).toBe(p)
  })

  it('shows a legend a panel saved as hidden as a list', () => {
    const p = panel(kind, { options: { legend: { displayMode: 'hidden' } } })
    expect(quickValue(p, undefined, 'legend')).toBe(false)
    expect(withQuick(p, { legend: true }).options).toEqual({ legend: { displayMode: 'list', showLegend: true } })
  })
})

describe('the toggles that are not the legend', () => {
  it('are a time series\' alone: a bar chart ignores stack, axis and tooltip', () => {
    const p = panel('barchart', { options: { legend: { showLegend: true } } })
    expect(quickOffered(p)).toBe(false)
    expect(withQuick(p, { stack: true, axis: false, tooltip: false })).toBe(p)
    const q = withQuick(p, { legend: false, stack: true, axis: false, tooltip: false })
    expect(q.options).toEqual({ legend: { showLegend: false } })
    expect(q.ext).toBeUndefined()
  })

  it('leave a panel with no legend alone', () => {
    const stat = panel('stat')
    expect(legendOfPanelTo({ a: stat }, {}, 'a')).toBeNull()
    expect(withQuick(stat, { legend: false })).toBe(stat)
  })
})

describe('"d l"', () => {
  it('hides every legend when any panel of a kind with one shows its own, else shows them all', () => {
    const panels = { a: panel('barchart'), b: panel('piechart'), c: panel('stat') }
    expect(allLegends(panels, {})).toBe(false)
    expect(legendsTo(panels, {})).toEqual({ a: { legend: false }, b: { legend: false } })
    expect(allLegends(panels, { a: { legend: false }, b: { legend: false } })).toBe(true)
  })
})
