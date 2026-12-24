import { describe, expect, it } from 'vitest'

import type { HeatGrid } from './distribution'
import { columnOfSec, snapToColumn } from './heatmapSelect'
import { HeatmapCells } from './HeatmapCells'
import { sameCellProps, type CellsProps } from './heatCellLook'
import { cursorFromEvent, secOf, type Sender } from './useSharedCursor'

// the value the shared cursor keeps for a heatmap after an event (what the hook sets, as its column), undefined for an event left alone
function columnFromEvent(type: string, src: Sender | null, fromMs: number, toMs: number, times: readonly number[]): number | null | undefined {
  const frac = cursorFromEvent(type, src, fromMs, toMs)
  if (frac === undefined) return undefined
  const kept = snapToColumn(times, fromMs, toMs)(frac)
  return kept === null ? null : columnOfSec(times, secOf(kept, fromMs, toMs))
}

const grid = { times: [1000, 1060, 1120, 1180], rows: [{ label: '1', upper: 1 }], cells: [[1, 2, 3, 4]], max: 4, fromLe: false, turned: false, folded: false, notes: [] } as unknown as HeatGrid
const props = (over: Partial<CellsProps> = {}): CellsProps => ({
  grid, color: { scale: 'exponential', exponent: 0.5, steps: 64, min: null, max: null, reverse: false }, hideLE: null, hideGE: null, gap: 1, token: 'series-1',
  tipMode: 'single', richTip: false, rowUnit: undefined, rowDecimals: undefined, cellUnit: undefined, cellDecimals: undefined, ...over,
})
const graph = (sec: number | null) => ({ cursor: { sync: { values: [sec, null] } } })

describe('the heatmap cells are made again only when the picture changes', () => {
  it('is a memo component that compares by sameCellProps', () => {
    const memo = HeatmapCells as unknown as { $$typeof: symbol; compare: unknown }
    expect(memo.$$typeof).toBe(Symbol.for('react.memo'))
    expect(memo.compare).toBe(sameCellProps)
  })
  it('counts no new draw of the cells while another graph\'s cursor moves inside one column, and one for each column it passes', () => {
    const from = 1_000_000
    const to = 1_240_000
    // pixels of another graph: 1065 s, 1080 s, 1110 s are all in the column that starts at 1060 s; 1130 s is in the next
    const moves = [1065, 1080, 1110, 1130, 1135, 1190, 1195]
    let column: number | null | undefined = null
    const states: (number | null)[] = []
    let draws = 0
    for (const sec of moves) {
      const next = columnFromEvent('mousemove', graph(sec), from, to, grid.times)
      if (next === undefined) continue
      // React sets a state to the value it has without drawing again
      if (!Object.is(next, column)) {
        column = next
        states.push(next)
        // the body draws again for the new column; its cells are asked for the same props, the same grid and a colour object made again
        if (!sameCellProps(props(), props({ color: { ...props().color } }))) draws++
      }
    }
    expect(states).toEqual([1, 2, 3])
    expect(draws).toBe(0)
  })
  it('is another picture when the answer, the colour, the hidden counts, the gap, the token, the tooltip or a unit changes', () => {
    expect(sameCellProps(props(), props({ color: { ...props().color } }))).toBe(true)
    for (const over of [
      { grid: { ...grid } as HeatGrid }, { color: { ...props().color, max: 9 } }, { hideLE: 1 }, { hideGE: 3 }, { gap: 2 }, { token: 'series-2' },
      { tipMode: 'multi' as const }, { richTip: true }, { rowUnit: 's' }, { cellDecimals: 2 },
    ]) expect(sameCellProps(props(), props(over)), JSON.stringify(Object.keys(over))).toBe(false)
  })
  it('gives the same column for every move inside it and none off the plot', () => {
    const from = 1_000_000
    const to = 1_240_000
    expect(columnFromEvent('mousemove', graph(1061), from, to, grid.times)).toBe(1)
    expect(columnFromEvent('mousemove', graph(1119), from, to, grid.times)).toBe(1)
    expect(columnFromEvent('mousemove', graph(null), from, to, grid.times)).toBeNull()
    expect(columnFromEvent('click', graph(1061), from, to, grid.times)).toBeUndefined()
  })
})
