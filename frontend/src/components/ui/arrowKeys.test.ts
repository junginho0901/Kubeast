import type { KeyboardEvent } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { nextIndex, pressByArrow } from './arrowKeys'
import { pressScale } from './pressScale'

describe('arrow keys of a group', () => {
  const enabled = [true, false, true, true]

  it('moves past disabled items and around the ends', () => {
    expect(nextIndex('ArrowRight', 0, enabled)).toBe(2)
    expect(nextIndex('ArrowRight', 3, enabled)).toBe(0)
    expect(nextIndex('ArrowLeft', 0, enabled)).toBe(3)
    expect(nextIndex('Home', 3, enabled)).toBe(0)
    expect(nextIndex('End', 0, enabled)).toBe(3)
    expect(nextIndex('ArrowDown', 0, enabled)).toBeNull()
    expect(nextIndex('ArrowDown', 0, enabled, true)).toBe(2)
    expect(nextIndex('a', 0, enabled)).toBeNull()
  })

  it('focuses and presses the item it lands on', () => {
    const items = enabled.map((ok) => ({ disabled: !ok, focus: vi.fn(), click: vi.fn() }))
    const preventDefault = vi.fn()
    pressByArrow({ key: 'ArrowRight', target: items[0], currentTarget: { querySelectorAll: () => items }, preventDefault } as unknown as KeyboardEvent<HTMLElement>, 'button')
    expect(items[2].focus).toHaveBeenCalled()
    expect(items[2].click).toHaveBeenCalled()
    expect(preventDefault).toHaveBeenCalled()
  })

  it('only moves the focus when activation is manual', () => {
    const items = enabled.map((ok) => ({ disabled: !ok, focus: vi.fn(), click: vi.fn() }))
    pressByArrow({ key: 'ArrowRight', target: items[0], currentTarget: { querySelectorAll: () => items }, preventDefault: vi.fn() } as unknown as KeyboardEvent<HTMLElement>, 'button', false, 'manual')
    expect(items[2].focus).toHaveBeenCalled()
    expect(items[2].click).not.toHaveBeenCalled()
  })
})

describe("SEED's pressed scale", () => {
  it('gives two pixels of the larger of height, a quarter of the width and 24', () => {
    expect(pressScale(100, 36)).toBeCloseTo(34 / 36)
    expect(pressScale(400, 36)).toBeCloseTo(0.98)
    expect(pressScale(16, 16)).toBeCloseTo(22 / 24)
  })
})
