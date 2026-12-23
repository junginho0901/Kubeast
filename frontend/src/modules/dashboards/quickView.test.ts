import { describe, expect, it } from 'vitest'

import type { Panel } from './model'
import { legendOf } from './panels/timeseries'
import { allLegends, legendOfPanelTo, legendsTo, quickOffered, quickValue, toggled, withQuick } from './quickView'

const series = (extra: Partial<Panel> = {}): Panel => ({ kind: 'timeseries', title: 'cpu', ...extra } as Panel)

describe('the quick toggles of a time series panel', () => {
  it('reads what the panel was saved with', () => {
    const p = series()
    expect(quickValue(p, undefined, 'legend')).toBe(true)
    expect(quickValue(p, undefined, 'stack')).toBe(false)
    expect(quickValue(p, undefined, 'axis')).toBe(true)
    expect(quickValue(p, undefined, 'tooltip')).toBe(true)
    const saved = series({ options: { legend: { showLegend: false }, tooltip: { mode: 'none' } }, ext: { 'fieldConfig.defaults.custom': { stacking: { mode: 'percent' }, axisPlacement: 'hidden' } } })
    expect(quickValue(saved, undefined, 'legend')).toBe(false)
    expect(quickValue(saved, undefined, 'tooltip')).toBe(false)
    expect(quickValue(saved, undefined, 'stack')).toBe(true)
    expect(quickValue(saved, undefined, 'axis')).toBe(false)
    expect(quickValue(series({ options: { legend: { displayMode: 'hidden' } } }), undefined, 'legend')).toBe(false)
  })

  it('draws the panel as the toggles ask and never changes the panel it was given', () => {
    const p = series({ options: { legend: { showLegend: true, placement: 'right' } } })
    const before = JSON.stringify(p)
    const q = withQuick(p, { legend: false, stack: true, axis: false, tooltip: false })
    expect(q).not.toBe(p)
    expect(JSON.stringify(p)).toBe(before)
    expect(q.options).toEqual({ legend: { showLegend: false, placement: 'right' }, tooltip: { mode: 'none' } })
    expect(q.ext?.['fieldConfig.defaults.custom']).toEqual({ stacking: { mode: 'normal' }, axisPlacement: 'hidden' })
    // and back to what it was saved with
    expect(withQuick(q, { legend: true, stack: false, axis: true, tooltip: true }).options).toEqual({ legend: { showLegend: true, placement: 'right' }, tooltip: { mode: 'multi' } })
  })

  it('gives the same panel back when no toggle changes anything, and leaves other kinds alone', () => {
    const p = series()
    expect(withQuick(p, undefined)).toBe(p)
    expect(withQuick(p, {})).toBe(p)
    expect(withQuick(p, { legend: true, axis: true })).toBe(p)
    const stat = { kind: 'stat' } as Panel
    expect(quickOffered(stat)).toBe(false)
    expect(withQuick(stat, { legend: false })).toBe(stat)
  })

  it('turns one key over from what is drawn now', () => {
    const p = series()
    const a = toggled(p, undefined, 'legend')
    expect(a).toEqual({ legend: false })
    expect(toggled(p, a, 'legend')).toEqual({ legend: true })
    expect(toggled(p, a, 'stack')).toEqual({ legend: false, stack: true })
  })

  it('hides every legend at once while any is shown, else shows them all', () => {
    const panels = { a: series(), b: series({ options: { legend: { showLegend: false } } }), c: { kind: 'stat' } as Panel }
    expect(allLegends(panels, {})).toBe(false)
    const hidden = legendsTo(panels, {})
    expect(hidden.a).toEqual({ legend: false })
    expect(hidden.c).toBeUndefined()
    expect(allLegends(panels, hidden)).toBe(true)
    const shown = legendsTo(panels, hidden)
    expect(shown.a.legend).toBe(true)
    expect(shown.b.legend).toBe(true)
  })

  it('shows the legend of a panel saved with displayMode hidden, as the panel reads it', () => {
    const p = series({ options: { legend: { displayMode: 'hidden' } } })
    const shown = withQuick(p, { legend: true })
    expect(legendOf(shown as never).show).toBe(true)
    expect(quickValue(shown, undefined, 'legend')).toBe(true)
    const all = legendsTo({ a: p }, {})
    expect(legendOf(withQuick(p, all.a) as never).show).toBe(true)
  })
})

describe('"p l" on one panel', () => {
  it('turns the legend of a time series over and leaves the others, a panel with no legend toggle, or none there, as they are', () => {
    const p = series()
    const out = legendOfPanelTo({ a: p, b: series() }, { b: { stack: true } }, 'a')
    expect(out).toEqual({ a: { legend: false }, b: { stack: true } })
    expect(legendOfPanelTo({ a: { kind: 'stat', title: 's' } as Panel }, {}, 'a')).toBeNull()
    expect(legendOfPanelTo({ a: p }, {}, 'gone')).toBeNull()
  })
})
