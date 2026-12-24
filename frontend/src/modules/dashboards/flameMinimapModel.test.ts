import { describe, expect, it } from 'vitest'

import { basisTotal, buildTree, FLAME_MINIMAP_ROWS, minimapOf, nodeAt, shareOf, stackText } from './panels/flame/model'

// PX-G1: the percentage basis and the minimap's window, which the three flame graphs share.
const tree = buildTree([
  { path: ['main', 'a', 'x'], weight: 6 },
  { path: ['main', 'a'], weight: 2 },
  { path: ['main', 'b'], weight: 4 },
])

describe('flame percentage basis', () => {
  it('takes a share of the whole graph or of the frame shown', () => {
    const a = nodeAt(tree, ['main', 'a'])!
    expect(shareOf(a, basisTotal(tree, a, 'root'))).toBeCloseTo(8 / 12)
    expect(shareOf(a, basisTotal(tree, a, 'view'))).toBe(1)
    expect(shareOf(nodeAt(tree, ['main', 'a', 'x'])!, basisTotal(tree, a, 'view'))).toBeCloseTo(6 / 8)
    expect(shareOf(a, 0)).toBe(0)
  })
})

describe('flame minimap', () => {
  it('marks the shown frame by its place in the whole', () => {
    const m = minimapOf(tree, ['main', 'b'])
    expect(m.window.x).toBeCloseTo(8 / 12, 2)
    expect(m.window.w).toBeCloseTo(4 / 12, 2)
    expect(minimapOf(tree, []).window).toEqual({ x: 0, w: 1 })
    expect(m.rects).toHaveLength(5)
    expect(m.rows).toBeLessThanOrEqual(FLAME_MINIMAP_ROWS)
  })
  it('gives a frame too narrow to draw a mark at its place', () => {
    const big = buildTree([{ path: ['a'], weight: 100000 }, { path: ['b'], weight: 1 }])
    const m = minimapOf(big, ['b'])
    expect(m.window.x).toBeGreaterThan(0.99)
    expect(m.window.w).toBeGreaterThan(0)
  })
  it('writes a stack as the panel reads one', () => {
    expect(stackText(['main', 'a', 'x'])).toBe('main;a;x')
  })
})
