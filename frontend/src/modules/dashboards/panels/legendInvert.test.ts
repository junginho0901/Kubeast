import { describe, expect, it } from 'vitest'

import { ALL_SHOWN, canInvert, hiddenOf, legendInvert, legendNameClick, legendSortedTold, legendToggle, seriesKeys } from './legendClick'

const keys = seriesKeys(['a', 'b', 'c', 'd'].map((name) => ({ name })))
const all = new Set(keys)
const hidden = (p: ReturnType<typeof legendInvert>, k = keys) => [...hiddenOf(p, k)].sort()

describe('legendInvert: the shown and the hidden series swapped', () => {
  it('does nothing while every series is shown (it would draw nothing)', () => {
    expect(canInvert(ALL_SHOWN, keys, all)).toBe(false)
    expect(legendInvert(ALL_SHOWN, keys, all)).toBe(ALL_SHOWN)
  })

  it('shows the hidden ones and hides the shown ones', () => {
    const one = legendNameClick(ALL_SHOWN, keys, 0, false, all)
    expect(hidden(one)).toEqual([1, 2, 3])
    expect(canInvert(one, keys, all)).toBe(true)
    expect(hidden(legendInvert(one, keys, all))).toEqual([0])
  })

  it('inverts one by one choices as well, and twice is the way back', () => {
    const off = legendToggle(legendToggle(ALL_SHOWN, keys, 1, all), keys, 3, all)
    expect(hidden(off)).toEqual([1, 3])
    const inverted = legendInvert(off, keys, all)
    expect(hidden(inverted)).toEqual([0, 2])
    expect(hidden(legendInvert(inverted, keys, all))).toEqual([1, 3])
  })

  it('leaves a series outside the legend as it is (one an override hid from the legend or the drawing)', () => {
    // series 3 is not in the legend's rows: it stays shown, series 2 stays hidden
    const inLegend = new Set(keys.slice(0, 3))
    const off = legendToggle(ALL_SHOWN, keys, 2, inLegend)
    expect(hidden(off)).toEqual([2])
    const inverted = legendInvert(off, keys, inLegend)
    expect(hidden(inverted)).toEqual([0, 1])
    // the one outside the legend that was hidden stays hidden too
    const outsideHidden = { only: null, off: new Set([keys[3]]) }
    expect(canInvert(outsideHidden, keys, inLegend)).toBe(false)
    expect(hidden(legendInvert({ only: null, off: new Set([keys[1], keys[3]]) }, keys, inLegend))).toEqual([0, 2, 3])
  })

  it('does not ask the search box: it works on every row of the legend', () => {
    // the function has no search argument; a hidden row that no search shows is inverted as the rest
    const off = { only: null, off: new Set([keys[2]]) }
    expect(hidden(legendInvert(off, keys, all))).toEqual([0, 1, 3])
  })

  it('a choice that names no series in the answer now counts as all shown', () => {
    const gone = { only: new Set(['{"gone"}']), off: new Set<string>() }
    expect(canInvert(gone, keys, all)).toBe(false)
  })
})

describe('legendSortedTold: the order told to the chat has a column and a direction, no value', () => {
  it('names the calculation or the name column and the direction', () => {
    expect(legendSortedTold({ key: 1, desc: true }, ['lastNotNull', 'max'])).toBe('max desc')
    expect(legendSortedTold({ key: 'name', desc: false }, ['max'])).toBe('name asc')
  })

  it('tells nothing before a click or for a column that is not there', () => {
    expect(legendSortedTold(undefined, ['max'])).toBeUndefined()
    expect(legendSortedTold(null, ['max'])).toBeUndefined()
    expect(legendSortedTold({ key: 4, desc: true }, ['max'])).toBeUndefined()
  })
})
