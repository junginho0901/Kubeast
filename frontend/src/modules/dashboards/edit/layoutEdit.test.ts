import { describe, expect, it } from 'vitest'

import type { Spec } from '../model'
import {
  addToSection, clampRect, compact, editSections, moveToSection, nudge, place, placePanel, removeFromSections, resize, writeLayout, type EditItem,
} from './layoutEdit'

// The layout editor's moves on Grafana's grid: the sections a layout cuts into, a move that pushes and lets the others
// fall up, the keyboard's steps, and the layout written back with each row after the section above it.

const at = (items: EditItem[]) => Object.fromEntries(items.map((i) => [i.panel, [i.x, i.y, i.w, i.h]]))

function overlapping(items: EditItem[]): string[] {
  const out: string[] = []
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]
      const b = items[j]
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.push(`${a.panel}/${b.panel}`)
    }
  }
  return out
}

const layout: Spec['layout'] = {
  items: [
    { panel: 'a', x: 0, y: 0, w: 12, h: 8 },
    { panel: 'b', x: 12, y: 0, w: 12, h: 8 },
    { panel: 'c', x: 0, y: 9, w: 24, h: 6 },
  ],
  rows: [
    { title: 'Pods', y: 8 },
    { title: 'Nodes', y: 15, collapsed: true, items: [{ panel: 'd', x: 0, y: 16, w: 8, h: 4 }, { panel: 'e', x: 8, y: 16, w: 8, h: 4 }], ext: { keep: 1 } },
  ],
}

describe('the sections of a layout', () => {
  it('cuts the panels above the first row, then each row with its own, a folded row holding them itself', () => {
    const s = editSections(layout)
    expect(s.map((x) => [x.row?.title ?? null, at(x.items)])).toEqual([
      [null, { a: [0, 0, 12, 8], b: [12, 0, 12, 8] }],
      ['Pods', { c: [0, 0, 24, 6] }],
      ['Nodes', { d: [0, 0, 8, 4], e: [8, 0, 8, 4] }],
    ])
    expect(s[2].row).toEqual({ title: 'Nodes', collapsed: true, ext: { keep: 1 } })
  })

  it('writes an unchanged layout back as it was', () => {
    expect(writeLayout(editSections(layout), layout)).toEqual(layout)
    expect(writeLayout(editSections({ items: [{ panel: 'a', x: 0, y: 0, w: 24, h: 4 }] }), { items: [] })).toEqual({ items: [{ panel: 'a', x: 0, y: 0, w: 24, h: 4 }] })
  })

  it('moves each row down when the section above it grows, a folded row keeping its panels inside', () => {
    const s = editSections(layout)
    const grown = writeLayout(addToSection(s, 0, 'f'), layout)
    expect(grown.items?.find((i) => i.panel === 'f')).toEqual({ panel: 'f', x: 0, y: 8, w: 12, h: 8 })
    expect(grown.rows?.map((r) => [r.title, r.y])).toEqual([['Pods', 16], ['Nodes', 23]])
    expect(grown.items?.find((i) => i.panel === 'c')?.y).toBe(17)
    expect(grown.rows?.[1].items?.map((i) => [i.panel, i.y])).toEqual([['d', 24], ['e', 24]])
    expect(grown.items?.some((i) => i.panel === 'd')).toBe(false)
  })
})

describe('a move', () => {
  const two: EditItem[] = [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }, { panel: 'b', x: 0, y: 8, w: 12, h: 8 }, { panel: 'c', x: 12, y: 0, w: 12, h: 4 }]

  it('pushes the panel it lands on below it', () => {
    expect(at(place(two, 'c', { x: 6, y: 0, w: 12, h: 4 }))).toEqual({ c: [6, 0, 12, 4], a: [0, 4, 12, 8], b: [0, 12, 12, 8] })
  })

  it('changes place with the panel below once it is moved past its height, and the others fall up', () => {
    expect(at(place(two, 'a', { x: 0, y: 4, w: 12, h: 8 }))).toEqual(at(two))
    expect(at(place(two, 'a', { x: 0, y: 8, w: 12, h: 8 }))).toEqual({ b: [0, 0, 12, 8], a: [0, 8, 12, 8], c: [12, 0, 12, 4] })
    expect(at(place(two, 'a', { x: 0, y: 40, w: 12, h: 8 }))).toEqual({ b: [0, 0, 12, 8], a: [0, 8, 12, 8], c: [12, 0, 12, 4] })
  })

  it('keeps the panel on the grid: one cell at least, inside the 24 columns, not above the first line', () => {
    expect(clampRect({ x: 20, y: -3, w: 10, h: 0 })).toEqual({ x: 14, y: 0, w: 10, h: 1 })
    expect(clampRect({ x: -2, y: 2.6, w: 40, h: 3.2 })).toEqual({ x: 0, y: 3, w: 24, h: 3 })
  })

  it('lets nothing overlap and leaves no gap above a panel, whatever the moves', () => {
    let items: EditItem[] = Array.from({ length: 9 }, (_, i) => ({ panel: `p${i}`, x: (i % 3) * 8, y: Math.floor(i / 3) * 6, w: 8, h: 6 }))
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    for (let step = 0; step < 300; step++) {
      items = place(items, `p${rand(9)}`, { x: rand(24), y: rand(30), w: 1 + rand(24), h: 1 + rand(10) })
      expect(overlapping(items), `step ${step}`).toEqual([])
      expect(items.every((i) => i.y >= 0 && i.x >= 0 && i.x + i.w <= 24 && i.w >= 1 && i.h >= 1)).toBe(true)
      expect(compact(items)).toEqual(items)
    }
  })
})

describe('the keyboard steps', () => {
  const two: EditItem[] = [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }, { panel: 'b', x: 0, y: 8, w: 12, h: 8 }]

  it('passes the panel below with one step down, and the panel above with one step up', () => {
    const down = nudge(two, 'a', 'down')
    expect(at(down)).toEqual({ b: [0, 0, 12, 8], a: [0, 8, 12, 8] })
    expect(at(nudge(down, 'a', 'up'))).toEqual(at(two))
  })

  it('moves a column left or right, and goes no further at an edge', () => {
    expect(at(nudge(two, 'b', 'right'))).toEqual({ a: [0, 0, 12, 8], b: [1, 8, 12, 8] })
    expect(nudge(two, 'a', 'left')).toBe(two)
    const right: EditItem[] = [{ panel: 'r', x: 12, y: 0, w: 12, h: 4 }]
    expect(nudge(right, 'r', 'right')).toBe(right)
    expect(nudge(two, 'a', 'up')).toBe(two)
    expect(nudge(two, 'b', 'down')).toBe(two)
  })

  it('makes a panel wider, narrower, taller or shorter, inside the grid and never under one cell', () => {
    expect(at(resize(two, 'a', 'right')).a).toEqual([0, 0, 13, 8])
    expect(at(resize(two, 'a', 'up')).a).toEqual([0, 0, 12, 7])
    expect(at(resize(two, 'a', 'down'))).toEqual({ a: [0, 0, 12, 9], b: [0, 9, 12, 8] })
    const full: EditItem[] = [{ panel: 'f', x: 0, y: 0, w: 24, h: 1 }]
    expect(resize(full, 'f', 'right')).toBe(full)
    expect(resize(full, 'f', 'up')).toBe(full)
  })
})

describe('a panel between sections', () => {
  it('goes under the panels of the section it is moved to, and the one it left falls up', () => {
    const s = moveToSection(editSections(layout), 'a', 1)
    expect(at(s[0].items)).toEqual({ b: [12, 0, 12, 8] })
    expect(at(s[1].items)).toEqual({ c: [0, 0, 24, 6], a: [0, 6, 12, 8] })
  })

  it('leaves the layout as it was when the numbers do not move it, and places a new panel where they say', () => {
    expect(placePanel(layout, 'a', { section: 0, x: 0, y: 0, w: 12, h: 8 })).toBe(layout)
    const added = placePanel(layout, 'n', { section: 1, x: 0, y: 6, w: 6, h: 3 })
    expect(added.items?.find((i) => i.panel === 'n')).toEqual({ panel: 'n', x: 0, y: 15, w: 6, h: 3 })
    expect(added.rows?.[1].y).toBe(18)
  })

  it('takes a panel out and lets its section fall up', () => {
    const s = removeFromSections(editSections(layout), 'd')
    expect(at(s[2].items)).toEqual({ e: [8, 0, 8, 4] })
  })
})
