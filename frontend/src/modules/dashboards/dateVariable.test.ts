import { describe, expect, it } from 'vitest'
import { dayStartMs, formatDay, isDay, todayIn, validZone } from './dateVariable'

describe('date variable', () => {
  it('reads only real days', () => {
    expect(isDay('2026-12-10')).toBe(true)
    expect(isDay('2026-02-30')).toBe(false)
    expect(isDay('26-12-10')).toBe(false)
    expect(isDay('')).toBe(false)
  })
  it('writes the day in a format', () => {
    expect(formatDay('2026-12-09', '')).toBe('2026-12-09')
    expect(formatDay('2026-12-09', 'DD/MM/YYYY')).toBe('09/12/2026')
    expect(formatDay('2026-02-03', 'YY-M-D')).toBe('26-2-3')
    expect(formatDay('2026-12-09', 'MMM D, ddd')).toBe('Dec 9, Wed')
    expect(formatDay('2026-12-09', 'dddd MMMM')).toBe('Wednesday December')
    expect(formatDay('nope', 'YYYY')).toBe('')
  })
  it('gives the start of the day in a zone', () => {
    expect(dayStartMs('1970-01-02', 'UTC')).toBe(86400000)
    expect(dayStartMs('1970-01-02', 'Asia/Seoul')).toBe(86400000 - 9 * 3600000)
    expect(formatDay('1970-01-02', 'X', 'Asia/Seoul')).toBe(String((86400000 - 9 * 3600000) / 1000))
    expect(formatDay('1970-01-02', 'x', 'UTC')).toBe('86400000')
  })
  it('starts a day that has no midnight at its first hour', () => {
    // Santiago set its clocks forward at midnight on 2026-09-06: the day starts at 01:00 local, 04:00Z
    expect(new Date(dayStartMs('2026-09-06', 'America/Santiago')).toISOString()).toBe('2026-09-06T04:00:00.000Z')
  })
  it('reads today in the zone', () => {
    const at = Date.UTC(2026, 11, 9, 20, 0, 0) // 05:00 on the 10th in Seoul
    expect(todayIn('UTC', at)).toBe('2026-12-09')
    expect(todayIn('Asia/Seoul', at)).toBe('2026-12-10')
    expect(todayIn('America/Los_Angeles', at)).toBe('2026-12-09')
  })
  it('knows a zone name', () => {
    expect(validZone('Asia/Seoul')).toBe(true)
    expect(validZone('')).toBe(true)
    expect(validZone('Mars/Base')).toBe(false)
  })
})
