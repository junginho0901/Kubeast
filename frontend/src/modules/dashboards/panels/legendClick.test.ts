import { describe, expect, it } from 'vitest'

import { ALL_SHOWN, hiddenOf, legendCount, legendNameClick, legendToggle, legendVisibleTold, seriesKeys, type LegendPick } from './legendClick'
import { legendMatchesLabels } from './legendLayout'

const named = (...n: string[]) => seriesKeys(n.map((name) => ({ name })))
const hid = (p: LegendPick, keys: string[]) => [...hiddenOf(p, keys)].sort((a, b) => a - b)

describe('a series is known by its name and labels', () => {
  it('tells apart equal names with other labels and numbers exact twins', () => {
    const k = seriesKeys([{ name: 'cpu', labels: { pod: 'a' } }, { name: 'cpu', labels: { pod: 'b' } }, { name: 'cpu', labels: { pod: 'a' } }])
    expect(new Set(k).size).toBe(3)
  })
  it('does not depend on the order of the labels', () => {
    expect(seriesKeys([{ name: 'x', labels: { a: '1', b: '2' } }])).toEqual(seriesKeys([{ name: 'x', labels: { b: '2', a: '1' } }]))
  })
})

describe('a click on a legend name', () => {
  const keys = named('a', 'b', 'c')
  it('keeps only that series when all are shown', () => {
    expect(hid(legendNameClick(ALL_SHOWN, keys, 1, false), keys)).toEqual([0, 2])
  })
  it('brings all back when only that series is shown', () => {
    const one = legendNameClick(ALL_SHOWN, keys, 1, false)
    expect(hid(legendNameClick(one, keys, 1, false), keys)).toEqual([])
  })
  it('keeps only the clicked series when it was hidden or others are shown with it', () => {
    const one = legendToggle(ALL_SHOWN, keys, 0)
    expect(hid(legendNameClick(one, keys, 1, false), keys)).toEqual([0, 2])
    expect(hid(legendNameClick(one, keys, 0, false), keys)).toEqual([1, 2])
  })
  it('with Ctrl or Cmd shows or hides that series alone', () => {
    const p1 = legendNameClick(ALL_SHOWN, keys, 1, true)
    expect(hid(p1, keys)).toEqual([1])
    expect(hid(legendNameClick(p1, keys, 1, true), keys)).toEqual([])
    const only = legendNameClick(ALL_SHOWN, keys, 1, false)
    expect(hid(legendNameClick(only, keys, 2, true), keys)).toEqual([0])
  })
  it('a single series stays shown', () => {
    const one = named('a')
    expect(hid(legendNameClick(ALL_SHOWN, one, 0, false), one)).toEqual([])
  })
  it('the colour mark toggles one series and leaves the input as it was', () => {
    const before = legendToggle(ALL_SHOWN, keys, 0)
    const after = legendToggle(before, keys, 2)
    expect(hid(after, keys)).toEqual([0, 2])
    expect(hid(before, keys)).toEqual([0])
  })
})

describe('the choice survives a refreshed answer', () => {
  it('a series dropped before the chosen one', () => {
    const before = named('a', 'b', 'c')
    const p = legendNameClick(ALL_SHOWN, before, 2, false)
    expect(hid(p, named('b', 'c'))).toEqual([0])
  })
  it('a series put before the chosen one stays hidden', () => {
    const before = named('a', 'b', 'c')
    const p = legendNameClick(ALL_SHOWN, before, 1, false)
    expect(hid(p, named('a0', 'a', 'b', 'c'))).toEqual([0, 1, 3])
  })
  it('a chosen series that is gone leaves every series drawn, and a click then keeps the clicked one', () => {
    const before = named('a', 'b', 'c', 'd')
    const p = legendNameClick(ALL_SHOWN, before, 3, false)
    const now = named('a', 'b', 'c')
    expect(hid(p, now)).toEqual([])
    expect(hid(legendNameClick(p, now, 1, false), now)).toEqual([0, 2])
    // Ctrl or Cmd starts from what is drawn
    expect(hid(legendToggle(p, now, 1), now)).toEqual([1])
    // the choice is kept, so it applies again when the series is back
    expect(hid(p, before)).toEqual([0, 1, 2])
  })
  it('a label that changed makes another series, so the choice is not drawn as an empty plot', () => {
    const was = seriesKeys([{ name: 'cpu', labels: { instance: '1' } }, { name: 'mem', labels: { instance: '1' } }])
    const p = legendNameClick(ALL_SHOWN, was, 0, false)
    const now = seriesKeys([{ name: 'cpu', labels: { instance: '2' } }, { name: 'mem', labels: { instance: '2' } }])
    expect(hid(p, now)).toEqual([])
  })
  it('a series that comes back is shown as chosen', () => {
    const p = legendToggle(ALL_SHOWN, named('a', 'b'), 0)
    expect(hid(p, named('b'))).toEqual([])
    expect(hid(p, named('a', 'b'))).toEqual([0])
  })
})

describe('the legend search', () => {
  const names = ['api-0', 'api-1', 'db-0', 'Cache']
  it('keeps the rows whose name holds the text, case ignored', () => {
    const entries = names.map((name) => ({ name }))
    expect(legendMatchesLabels(entries, 'API')).toEqual([0, 1])
    expect(legendMatchesLabels(entries, ' cache ')).toEqual([3])
    expect(legendMatchesLabels(entries, '')).toEqual([0, 1, 2, 3])
  })
  it('counts the rows shown and matching, of all', () => {
    expect(legendCount(new Set([0]), [0, 1], 4)).toEqual({ n: 1, of: 4 })
  })
})

describe('what the chat is told', () => {
  it('nothing while all are shown, else the counts', () => {
    expect(legendVisibleTold(new Set(), 3)).toBeUndefined()
    expect(legendVisibleTold(new Set([0, 2]), 3)).toEqual({ shown: 1, of: 3 })
    expect(legendVisibleTold(new Set([7]), 3)).toBeUndefined()
  })
})
