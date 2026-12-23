import { describe, expect, it } from 'vitest'

import type { Panel } from '../../model'
import { legendLayoutOf, type LegendLayout } from '../../panels/legendLayout'
import { initialSort } from '../../panels/legendSort'
import { legendOf } from '../../panels/barGauge'
import { blank, choose, defOf, offered, shown } from './leditKit'

// L, legend: the legend options of every kind that draws the shared legend (legendLayout.ts) and of the bar gauge (barGauge.ts),
// each changed as the pane changes it and read by the drawing code.

const LEGENDED = ['timeseries', 'barchart', 'histogram', 'trend', 'xychart', 'candlestick']
const WITH_PIE = [...LEGENDED, 'piechart']

const layoutOf = (p: Panel, pie = false): LegendLayout => legendLayoutOf(p, pie)

const CASES: { id: string; kinds: string[]; chosen: string | boolean | string[]; written: unknown; read: (l: LegendLayout, p: Panel) => unknown; got: unknown }[] = [
  { id: 'legend.show', kinds: LEGENDED, chosen: false, written: false, read: (l) => l.show, got: false },
  { id: 'legend.mode', kinds: WITH_PIE, chosen: 'table', written: 'table', read: (l) => l.table, got: true },
  { id: 'legend.placement', kinds: LEGENDED, chosen: 'right', written: 'right', read: (l) => l.right, got: true },
  { id: 'legend.calcs', kinds: LEGENDED, chosen: ['max', 'mean'], written: ['max', 'mean'], read: (l) => l.calcs, got: ['max', 'mean'] },
  { id: 'legend.sortBy', kinds: LEGENDED, chosen: 'max', written: 'max', read: (_l, p) => initialSort((p.options as { legend: object }).legend, ['max'])?.key, got: 0 },
  { id: 'legend.sortDesc', kinds: LEGENDED, chosen: true, written: true, read: (_l, p) => initialSort({ ...(p.options as { legend: object }).legend, sortBy: 'max' }, ['max'])?.desc, got: true },
  { id: 'legend.width', kinds: WITH_PIE, chosen: '20%', written: '20%', read: (l) => l.width, got: '20%' },
  { id: 'legend.limit', kinds: WITH_PIE, chosen: '7', written: 7, read: (l) => l.limit, got: 7 },
  { id: 'legend.overflow', kinds: WITH_PIE, chosen: 'wrap', written: 'wrap', read: (l) => l.wrap, got: true },
]

describe('legend options: changed in the editor, written in the panel, read by the legend', () => {
  for (const c of CASES) {
    for (const kind of c.kinds) {
      // a pie chart has its own switch for showing the legend
      it(`${c.id} on ${kind}`, () => {
        const def = defOf(c.id)
        expect(offered(kind, c.id), 'offered').toBe(true)
        const p = choose(blank(kind), c.id, c.chosen)
        const legend = (p.options as { legend: Record<string, unknown> }).legend
        expect(legend[def.path[1]]).toEqual(c.written)
        expect(c.read(layoutOf(p), p)).toEqual(c.got)
        expect(shown(p, c.id)).toEqual(typeof c.chosen === 'string' && def.type === 'number' ? c.chosen : c.chosen)
      })
    }
  }

  it('offers the value columns and the sort to the kinds that have columns, and the width, limit and overflow to the pie chart too', () => {
    for (const id of ['legend.calcs', 'legend.sortBy', 'legend.sortDesc', 'legend.placement', 'legend.show']) expect(offered('piechart', id), id).toBe(false)
    for (const id of ['legend.mode', 'legend.width', 'legend.limit', 'legend.overflow', 'pie.legendPlacement']) expect(offered('piechart', id), id).toBe(true)
  })

  it('offers none of it to the kinds whose legend is not this one', () => {
    for (const kind of ['stat', 'gauge', 'table', 'logs', 'heatmap', 'state-timeline', 'status-history', 'text']) {
      for (const c of CASES) expect(offered(kind, c.id), `${kind} ${c.id}`).toBe(false)
    }
  })

  it('shows what the legend does while nothing is written, and writes nothing when the default is chosen again', () => {
    for (const c of CASES.filter((x) => typeof x.chosen !== 'object')) {
      const def = defOf(c.id)
      const p = blank('barchart')
      expect(String(shown(p, c.id)), c.id).toBe(String(def.fallback))
    }
    // the draw code's own defaults
    const l = layoutOf(blank('barchart'))
    expect([l.show, l.table, l.right, l.wrap, l.limit, l.width]).toEqual([true, false, false, false, null, null])
    const back = choose(choose(blank('barchart'), 'legend.mode', 'table'), 'legend.mode', 'list')
    expect(back.options).toBeUndefined()
    const off = choose(choose(blank('barchart'), 'legend.overflow', 'wrap'), 'legend.overflow', 'truncate')
    expect(off.options).toBeUndefined()
  })

  it('puts a pie chart legend on the right unless placed, as the pie chart draws it', () => {
    const def = defOf('pie.legendPlacement')
    expect(def.fallback).toBe('right')
    expect(layoutOf(blank('piechart'), true).right).toBe(true)
    expect(shown(blank('piechart'), 'pie.legendPlacement')).toBe('right')
    const p = choose(blank('piechart'), 'pie.legendPlacement', 'bottom')
    expect((p.options as { legend: { placement: string } }).legend.placement).toBe('bottom')
    expect(layoutOf(p, true).right).toBe(false)
    expect(choose(p, 'pie.legendPlacement', 'right').options).toBeUndefined()
  })

  it('sets the bar gauge legend the way the bar gauge reads it: hidden until switched on, at the bottom', () => {
    expect(legendOf(blank('bargauge').options)).toEqual({ show: false, placement: 'bottom' })
    expect(shown(blank('bargauge'), 'bargauge.legendShow')).toBe(false)
    const p = choose(choose(blank('bargauge'), 'bargauge.legendShow', true), 'bargauge.legendPlacement', 'right')
    expect(p.options).toEqual({ legend: { showLegend: true, placement: 'right' } })
    expect(legendOf((p.options as { legend: unknown }).legend)).toEqual({ show: true, placement: 'right' })
    expect(choose(choose(p, 'bargauge.legendShow', false), 'bargauge.legendPlacement', 'bottom').options).toBeUndefined()
    for (const kind of ['timeseries', 'stat', 'gauge']) expect(offered(kind, 'bargauge.legendShow'), kind).toBe(false)
  })
})
