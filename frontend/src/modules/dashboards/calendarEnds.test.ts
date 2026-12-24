import { describe, expect, it } from 'vitest'

import { parseTime, resolveRange } from './timeRange'

const at = (iso: string) => Date.parse(iso)
const range = (now: string, from: string, to: string, zone = 'utc', opts = {}) => {
  const r = resolveRange({ from, to }, at(now), zone, opts)!
  return [new Date(r.fromMs).toISOString(), new Date(r.toMs).toISOString()]
}
const previousMonth = (now: string) => range(now, 'now-1M/M', 'now-1M/M')

describe('calendar ranges on the days a month, year or clock is uneven', () => {
  it('Previous month on a 31st or late March is the month before', () => {
    expect(previousMonth('2026-12-31T15:00:00Z')).toEqual(['2026-11-01T00:00:00.000Z', '2026-11-30T23:59:59.999Z'])
    expect(previousMonth('2027-03-31T15:00:00Z')).toEqual(['2027-02-01T00:00:00.000Z', '2027-02-28T23:59:59.999Z'])
    expect(previousMonth('2028-03-30T15:00:00Z')).toEqual(['2028-02-01T00:00:00.000Z', '2028-02-29T23:59:59.999Z'])
    expect(previousMonth('2027-01-31T15:00:00Z')).toEqual(['2026-12-01T00:00:00.000Z', '2026-12-31T23:59:59.999Z'])
  })

  it('Previous fiscal quarter of a year that starts in April, on 31 December, is July to September', () => {
    expect(range('2026-12-31T15:00:00Z', 'now-1fQ/fQ', 'now-1fQ/fQ', 'utc', { fiscalYearStartMonth: 3 })).toEqual(['2026-07-01T00:00:00.000Z', '2026-09-30T23:59:59.999Z'])
  })

  it('a year before 29 February is 28 February', () => {
    expect(parseTime('now-1y', at('2028-02-29T12:00:00Z'), false, 'utc')).toBe(at('2027-02-28T12:00:00Z'))
  })

  it('a day the clocks change is 23 or 25 hours, and the repeated hour is the one now is in', () => {
    expect(range('2026-03-09T12:00:00Z', 'now-1d/d', 'now-1d/d', 'America/New_York')).toEqual(['2026-03-08T05:00:00.000Z', '2026-03-09T03:59:59.999Z'])
    expect(range('2026-11-01T06:30:15Z', 'now/h', 'now/h', 'America/New_York')).toEqual(['2026-11-01T06:00:00.000Z', '2026-11-01T06:59:59.999Z'])
    expect(range('2026-11-01T06:30:15Z', 'now-5m/m', 'now', 'America/New_York')).toEqual(['2026-11-01T06:25:00.000Z', '2026-11-01T06:30:15.000Z'])
  })
})
