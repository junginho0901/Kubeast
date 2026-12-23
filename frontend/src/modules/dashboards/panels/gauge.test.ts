import { describe, expect, it } from 'vitest'

import { angleOf, arcPath, barWidthOf, R, shapeOf } from './gauge'

describe('the gauge style and bar width', () => {
  it('keeps the 240 degree arc unless the circle is asked for', () => {
    expect(shapeOf(undefined)).toMatchObject({ from: -120, to: 120, box: '0 0 100 80' })
    expect(shapeOf('gauge')).toMatchObject({ from: -120, to: 120 })
    expect(shapeOf('circle')).toMatchObject({ from: 0, box: '0 0 100 100' })
    expect(shapeOf('circle').to).toBeGreaterThan(359)
    expect(shapeOf('circle').to).toBeLessThan(360)
  })

  it('places a value on the scale it is given, the circle filling clockwise from 12 o\'clock', () => {
    expect(angleOf(50, 0, 100)).toBe(0)
    expect(angleOf(0, 0, 100, shapeOf('circle'))).toBe(0)
    expect(angleOf(50, 0, 100, shapeOf('circle'))).toBeCloseTo(179.95)
    expect(angleOf(100, 0, 100, shapeOf('circle'))).toBeCloseTo(359.9)
    expect(angleOf(-5, 0, 100, shapeOf('circle'))).toBe(0)
  })

  it('draws the circle inside its own square box and starts it at the top', () => {
    const ring = shapeOf('circle')
    const d = arcPath(ring.from, ring.to, R, ring.cy)
    expect(d.startsWith('M 50.00 12.00')).toBe(true)
    const [x, y] = [50, ring.cy]
    expect(y + R + 4).toBeLessThanOrEqual(100)
    expect(x - R - 4).toBeGreaterThanOrEqual(0)
  })

  it('draws the bar at the share of its default width the option says, kept between a tenth and the whole', () => {
    expect(barWidthOf(undefined)).toBe(8)
    expect(barWidthOf(0.5)).toBe(4)
    expect(barWidthOf(0)).toBeCloseTo(0.8)
    expect(barWidthOf(3)).toBe(8)
    expect(barWidthOf('x')).toBe(8)
  })
})
