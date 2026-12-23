import { describe, expect, it } from 'vitest'

import { addToSection, fillRow, findSpace, matchHeight, startSize, type EditItem } from './layoutEdit'

const item = (panel: string, x: number, y: number, w: number, h: number): EditItem => ({ panel, x, y, w, h })
const at = (items: EditItem[]) => Object.fromEntries(items.map((i) => [i.panel, [i.x, i.y, i.w, i.h]]))

describe('the size a new panel starts at', () => {
  it('is the kind\'s, 12 by 8 for a kind with none', () => {
    expect(startSize('stat')).toEqual({ w: 6, h: 4 })
    expect(startSize('gauge')).toEqual({ w: 6, h: 6 })
    expect(startSize('timeseries')).toEqual({ w: 12, h: 8 })
    expect(startSize('table')).toEqual({ w: 12, h: 8 })
    expect(startSize('logs')).toEqual({ w: 24, h: 10 })
    expect(startSize('text')).toEqual({ w: 12, h: 4 })
    expect(startSize('something')).toEqual({ w: 12, h: 8 })
  })
})

describe('the first free place', () => {
  it('is the top left of an empty section', () => {
    expect(findSpace([], { w: 12, h: 8 })).toEqual({ x: 0, y: 0 })
  })

  it('is a gap beside the panels before the line under them', () => {
    expect(findSpace([item('a', 0, 0, 12, 8)], { w: 6, h: 4 })).toEqual({ x: 12, y: 0 })
    expect(findSpace([item('a', 0, 0, 6, 4), item('b', 12, 0, 12, 8)], { w: 6, h: 4 })).toEqual({ x: 6, y: 0 })
  })

  it('is under the panels when no gap holds the size', () => {
    expect(findSpace([item('a', 0, 0, 12, 8), item('b', 12, 0, 12, 8)], { w: 12, h: 8 })).toEqual({ x: 0, y: 8 })
    expect(findSpace([item('a', 0, 0, 24, 3), item('b', 0, 3, 18, 5)], { w: 12, h: 4 })).toEqual({ x: 0, y: 8 })
  })

  it('puts a new panel there without moving the others', () => {
    const sections = [{ items: [item('a', 0, 0, 12, 8)] }]
    const grown = addToSection(sections, 0, 'n', startSize('stat'))
    expect(at(grown[0].items)).toEqual({ a: [0, 0, 12, 8], n: [12, 0, 6, 4] })
  })
})

describe('filling a row and matching its height', () => {
  const row = [item('a', 0, 0, 6, 5), item('b', 6, 0, 6, 4), item('c', 12, 0, 6, 4), item('d', 0, 5, 24, 4)]

  it('spreads the panels of a row over the 24 columns, the rest columns to the first ones', () => {
    expect(at(fillRow(row, 'a'))).toEqual({ a: [0, 0, 8, 5], b: [8, 0, 8, 4], c: [16, 0, 8, 4], d: [0, 5, 24, 4] })
    const four = [item('a', 0, 0, 5, 4), item('b', 5, 0, 5, 4), item('c', 10, 0, 5, 4), item('d', 15, 0, 5, 4), item('e', 20, 0, 4, 4)]
    expect(fillRow(four, 'a').map((i) => i.w)).toEqual([5, 5, 5, 5, 4])
  })

  it('leaves a panel alone in its row', () => {
    expect(fillRow(row, 'd')).toBe(row)
  })

  it('makes the row as tall as its tallest panel', () => {
    expect(at(matchHeight(row, 'b'))).toEqual({ a: [0, 0, 6, 5], b: [6, 0, 6, 5], c: [12, 0, 6, 5], d: [0, 5, 24, 4] })
  })
})
