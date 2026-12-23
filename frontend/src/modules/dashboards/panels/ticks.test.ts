import { describe, expect, it } from 'vitest'
import { tickText } from './timeseries'

describe('y-axis ticks', () => {
  it('drops the zeros after the point where no decimals are fixed', () => {
    expect(tickText(0.5, 'none')).toBe('0.5')
    expect(tickText(2, 'none')).toBe('2')
    expect(tickText(0, 'none')).toBe('0')
    expect(tickText(1500, 'none')).toBe('1500')
    expect(tickText(0.25, 'percentunit')).toBe('25%')
  })

  it('leaves the exponent of a value written with one alone', () => {
    expect(tickText(1.5e-10, 'none')).toBe('1.5e-10')
    expect(tickText(2.5e-10, 'none')).toBe('2.5e-10')
    expect(tickText(1.5e30, 'none')).toBe('1.5e+30')
    expect(tickText(1e30, 'none')).toBe('1e+30')
  })

  it('keeps the decimals a panel fixes', () => {
    expect(tickText(0.5, 'none', 3)).toBe('0.500')
  })
})
