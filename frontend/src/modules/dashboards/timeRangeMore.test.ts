import { describe, expect, it } from 'vitest'

import type { Dashboard } from './model'
import { applySettings, blankDashboard, settingsForm, settingsProblems } from './edit/draft'
import { CALENDAR_RANGES, QUICK_RANGES, autoRefreshSeconds, calendarOf, calendarRanges, delayMs, offsetText, parseTime, refreshChoices, refreshSeconds, resolveRange, resolveSpecRange, withRecent } from './timeRange'
import { cutFuture, movedRange, shifted, zoomedOut } from './zoom'

const NOW = Date.UTC(2026, 11, 13, 10, 30, 0)
const H = 3_600_000

describe('quick and calendar ranges', () => {
  it('offers 6M, 1y and 2y', () => {
    expect(QUICK_RANGES.map((q) => q.key)).toEqual(expect.arrayContaining(['6M', '1y', '2y']))
    const r = resolveRange({ from: 'now-1y', to: 'now' }, NOW, 'utc')!
    expect(r.toMs - r.fromMs).toBe(365 * 24 * H)
  })

  it('reads each calendar range in the zone of the view', () => {
    const today = resolveRange({ from: 'now/d', to: 'now/d' }, NOW, 'utc')!
    expect(today.fromMs).toBe(Date.UTC(2026, 11, 13))
    expect(today.toMs).toBe(Date.UTC(2026, 11, 14) - 1)
    const yesterday = resolveRange({ from: 'now-1d/d', to: 'now-1d/d' }, NOW, 'utc')!
    expect(yesterday.fromMs).toBe(Date.UTC(2026, 11, 12))
    expect(yesterday.toMs).toBe(Date.UTC(2026, 11, 13) - 1)
    expect(parseTime('now-1M/M', NOW, false, 'utc')).toBe(Date.UTC(2026, 10, 1))
    expect(parseTime('now-1M/M', NOW, true, 'utc')).toBe(Date.UTC(2026, 11, 1) - 1)
    expect(parseTime('now/y', NOW, false, 'utc')).toBe(Date.UTC(2026, 0, 1))
    for (const c of CALENDAR_RANGES) expect(resolveRange(c, NOW, 'utc'), c.key).not.toBeNull()
  })

  it('knows a calendar range and keeps it out of the recent list', () => {
    expect(calendarOf({ from: 'now/d', to: 'now' })?.key).toBe('todaySoFar')
    expect(calendarOf({ from: 'now-3h', to: 'now' })).toBeNull()
    expect(withRecent([], { from: 'now/w', to: 'now' })).toEqual([])
  })
})

describe('Auto refresh', () => {
  it('takes about a 120th of the range, between 10 s and 1 h', () => {
    expect(autoRefreshSeconds(5 * 60_000)).toBe(10)
    expect(autoRefreshSeconds(H)).toBe(30)
    expect(autoRefreshSeconds(6 * H)).toBe(300)
    expect(autoRefreshSeconds(24 * H)).toBe(900)
    expect(autoRefreshSeconds(365 * 24 * H)).toBe(3600)
  })

  it('is read from the range, and off without one', () => {
    expect(refreshSeconds('auto', H)).toBe(30)
    expect(refreshSeconds('auto')).toBe(0)
    expect(refreshSeconds('1m', H)).toBe(60)
    expect(refreshChoices('')).toContain('auto')
    expect(refreshChoices('auto').filter((r) => r === 'auto')).toHaveLength(1)
  })
})

describe('the future', () => {
  it('is cut off by moving the range back, keeping its length', () => {
    const r = { fromMs: NOW - H, toMs: NOW }
    expect(cutFuture(shifted(r, 1), NOW)).toEqual(r)
    const out = cutFuture(zoomedOut(r), NOW)
    expect(out.toMs).toBe(NOW)
    expect(out.toMs - out.fromMs).toBe(2 * H)
    expect(cutFuture({ fromMs: NOW - 2 * H, toMs: NOW - H }, NOW)).toEqual({ fromMs: NOW - 2 * H, toMs: NOW - H })
  })
})

describe('calendar ranges in a named zone, the week start and the fiscal year', () => {
  // 2026-12-12 17:00 UTC is 12-13 02:00 in Seoul (Sunday) and 12-12 12:00 in New York (Saturday)
  const T = Date.UTC(2026, 11, 12, 17, 0, 0)

  it('rounds to the day of the named zone, whatever the browser\'s zone is', () => {
    const seoul = resolveRange({ from: 'now/d', to: 'now/d' }, T, 'Asia/Seoul')!
    expect(seoul.fromMs).toBe(Date.UTC(2026, 11, 12, 15))
    expect(seoul.toMs).toBe(Date.UTC(2026, 11, 13, 15) - 1)
    const ny = resolveRange({ from: 'now/d', to: 'now/d' }, T, 'America/New_York')!
    expect(ny.fromMs).toBe(Date.UTC(2026, 11, 12, 5))
    expect(ny.toMs).toBe(Date.UTC(2026, 11, 13, 5) - 1)
    expect(resolveRange({ from: 'now/d', to: 'now/d' }, T, 'utc')!.fromMs).toBe(Date.UTC(2026, 11, 12))
  })

  it('takes a month and a year of the named zone', () => {
    expect(parseTime('now/M', T, false, 'Asia/Seoul')).toBe(Date.UTC(2026, 10, 30, 15))
    expect(parseTime('now-1y/y', T, true, 'Asia/Seoul')).toBe(Date.UTC(2025, 11, 31, 15) - 1)
  })

  it('starts a week on the day the dashboard says', () => {
    // 2026-12-13 is a Sunday
    const sun = Date.UTC(2026, 11, 13, 12)
    expect(parseTime('now/w', sun, false, 'utc')).toBe(Date.UTC(2026, 11, 13))
    expect(parseTime('now/w', sun, false, 'utc', { weekStart: 'monday' })).toBe(Date.UTC(2026, 11, 7))
    expect(parseTime('now/w', sun, false, 'utc', { weekStart: 'saturday' })).toBe(Date.UTC(2026, 11, 12))
    expect(parseTime('now/w', sun, true, 'utc', { weekStart: 'monday' })).toBe(Date.UTC(2026, 11, 14) - 1)
    expect(parseTime('now-1w/w', sun, false, 'utc', { weekStart: 'monday' })).toBe(Date.UTC(2026, 11, 0))
  })

  it('reads a fiscal year and quarter from the month it starts in, and a calendar quarter', () => {
    const t = Date.UTC(2026, 11, 13)
    expect(parseTime('now/fy', t, false, 'utc', { fiscalYearStartMonth: 3 })).toBe(Date.UTC(2026, 3, 1))
    expect(parseTime('now/fy', t, true, 'utc', { fiscalYearStartMonth: 3 })).toBe(Date.UTC(2027, 3, 1) - 1)
    expect(parseTime('now/fQ', t, false, 'utc', { fiscalYearStartMonth: 3 })).toBe(Date.UTC(2026, 9, 1))
    expect(parseTime('now/fy', Date.UTC(2026, 1, 10), false, 'utc', { fiscalYearStartMonth: 3 })).toBe(Date.UTC(2025, 3, 1))
    expect(parseTime('now/fy', t, false, 'utc')).toBe(Date.UTC(2026, 0, 1))
    expect(parseTime('now/Q', t, false, 'utc')).toBe(Date.UTC(2026, 9, 1))
    expect(parseTime('now-1fy/fy', t, false, 'utc', { fiscalYearStartMonth: 3 })).toBe(Date.UTC(2025, 3, 1))
  })

  it('has this week, this month, this year and previous year among the calendar ranges', () => {
    expect(CALENDAR_RANGES.map((c) => c.key)).toEqual(expect.arrayContaining(['thisWeek', 'thisMonth', 'thisYear', 'previousYear']))
    const prev = resolveRange(CALENDAR_RANGES.find((c) => c.key === 'previousYear')!, T, 'utc')!
    expect([prev.fromMs, prev.toMs]).toEqual([Date.UTC(2025, 0, 1), Date.UTC(2026, 0, 1) - 1])
  })
})

describe('days and weeks across a change of the clocks', () => {
  const NY = 'America/New_York'

  it('a day that is 25 hours long ends at the next midnight (the clocks go back on 2026-11-01)', () => {
    const r = resolveRange({ from: 'now/d', to: 'now/d' }, Date.UTC(2026, 10, 1, 12), NY)!
    expect(r.fromMs).toBe(Date.UTC(2026, 10, 1, 4))
    expect(r.toMs).toBe(Date.UTC(2026, 10, 2, 5) - 1)
  })

  it('a day that is 23 hours long ends at the next midnight (the clocks go forward on 2026-03-08)', () => {
    const r = resolveRange({ from: 'now/d', to: 'now/d' }, Date.UTC(2026, 2, 8, 12), NY)!
    expect(r.fromMs).toBe(Date.UTC(2026, 2, 8, 5))
    expect(r.toMs).toBe(Date.UTC(2026, 2, 9, 4) - 1)
  })

  it('yesterday at 23:30 on the day the clocks went back is the day before, not that day', () => {
    // 2026-11-01 23:30 EST
    const r = resolveRange({ from: 'now-1d/d', to: 'now-1d/d' }, Date.UTC(2026, 10, 2, 4, 30), NY)!
    expect(r.fromMs).toBe(Date.UTC(2026, 9, 31, 4))
    expect(r.toMs).toBe(Date.UTC(2026, 10, 1, 4) - 1)
  })

  it('a week that holds the change is a week of wall-clock days', () => {
    // Sunday 2026-11-01, the week starting that day
    const r = resolveRange({ from: 'now/w', to: 'now/w' }, Date.UTC(2026, 10, 1, 12), NY)!
    expect(r.fromMs).toBe(Date.UTC(2026, 10, 1, 4))
    expect(r.toMs).toBe(Date.UTC(2026, 10, 8, 5) - 1)
  })
})

describe('the range as the view and the preview work it out', () => {
  const T = Date.UTC(2026, 11, 13, 12)

  it('takes the now delay off now', () => {
    const plain = resolveSpecRange({ from: 'now-1h', to: 'now' }, T, 'utc')!
    const delayed = resolveSpecRange({ from: 'now-1h', to: 'now' }, T, 'utc', { nowDelay: '1m' })!
    expect(plain.toMs - delayed.toMs).toBe(60_000)
    expect(delayed.toMs - delayed.fromMs).toBe(H)
  })

  it('reads the week start and the fiscal year of the spec', () => {
    const week = (weekStart?: string) => resolveSpecRange({ from: 'now/w', to: 'now' }, T, 'utc', { weekStart })!.fromMs
    expect(week()).toBe(Date.UTC(2026, 11, 13))
    expect(week('monday')).toBe(Date.UTC(2026, 11, 7))
    // a fiscal year starting in February: December is 10 months in, so its quarter began in November, not October
    expect(resolveSpecRange({ from: 'now/fQ', to: 'now' }, T, 'utc', { fiscalYearStartMonth: 1 })!.fromMs).toBe(Date.UTC(2026, 10, 1))
    expect(resolveSpecRange({ from: 'now/fy', to: 'now' }, T, 'utc', { fiscalYearStartMonth: 1 })!.fromMs).toBe(Date.UTC(2026, 1, 1))
  })

  it('lists the fiscal ranges only for a fiscal year that does not start in January', () => {
    expect(calendarRanges(0).map((c) => c.key)).not.toContain('thisFiscalYear')
    expect(calendarRanges(undefined).length).toBe(CALENDAR_RANGES.length)
    expect(calendarRanges(3).map((c) => c.key)).toEqual(expect.arrayContaining(['thisFiscalYear', 'thisFiscalYearSoFar', 'previousFiscalYear', 'thisFiscalQuarter', 'thisFiscalQuarterSoFar', 'previousFiscalQuarter']))
    expect(calendarOf({ from: 'now/fy', to: 'now' })?.key).toBe('thisFiscalYearSoFar')
    const prev = resolveSpecRange(calendarRanges(3).find((c) => c.key === 'previousFiscalYear')!, T, 'utc', { fiscalYearStartMonth: 3 })!
    expect([prev.fromMs, prev.toMs]).toEqual([Date.UTC(2025, 3, 1), Date.UTC(2026, 3, 1) - 1])
  })
})

describe('zoom out and a press that changes nothing', () => {
  it('a range longer than a year keeps its length', () => {
    const two = { fromMs: NOW - 730 * 24 * H, toMs: NOW }
    const out = zoomedOut(two)
    expect(out.toMs - out.fromMs).toBe(730 * 24 * H)
  })

  it('forward on a range that ends at now is no move, back and zoom out are', () => {
    const r = { fromMs: NOW - H, toMs: NOW }
    expect(movedRange(r, (x) => shifted(x, 1), NOW)).toBeNull()
    expect(movedRange(r, (x) => shifted(x, -1), NOW)).toEqual({ fromMs: NOW - 1.5 * H, toMs: NOW - 0.5 * H })
    expect(movedRange(r, zoomedOut, NOW)).toEqual({ fromMs: NOW - 2 * H, toMs: NOW })
    // the page was read 5 s ago: still no move; 2 minutes ago: the range moves to end at now
    expect(movedRange({ fromMs: NOW - H - 5000, toMs: NOW - 5000 }, (x) => shifted(x, 1), NOW)).toBeNull()
    expect(movedRange({ fromMs: NOW - H - 120_000, toMs: NOW - 120_000 }, (x) => shifted(x, 1), NOW)).toEqual({ fromMs: NOW - H, toMs: NOW })
  })

  it('reads the now delay', () => {
    expect(delayMs('1m')).toBe(60_000)
    expect(delayMs('')).toBe(0)
    expect(delayMs('soon')).toBe(0)
  })
})

describe('the editor takes auto refresh and the picker settings', () => {
  const d: Dashboard = { ...blankDashboard('c1'), metadata: { name: 'n', title: 'N', scope: { cluster: 'c1' } }, spec: { time: { from: 'now-1h', to: 'now' }, panels: { a: { kind: 'text' } }, layout: { items: [] } } }

  it('does not refuse auto, and refuses a now delay over an hour', () => {
    const f = settingsForm(d, 'private')
    expect(settingsProblems({ ...f, refresh: 'auto' })).toEqual([])
    expect(settingsProblems({ ...f, nowDelay: '1m' })).toEqual([])
    expect(settingsProblems({ ...f, nowDelay: '2h' }).map((p) => p.field)).toEqual(['nowDelay'])
    expect(settingsProblems({ ...f, nowDelay: 'soon' }).map((p) => p.field)).toEqual(['nowDelay'])
  })

  it('writes the settings into the dashboard and takes them out when they are the default', () => {
    const f = settingsForm(d, 'private')
    const out = applySettings(d, { ...f, refresh: 'auto', weekStart: 'monday', fiscalYear: '3', nowDelay: ' 1m ', hideTimePicker: true })
    expect([out.spec.refresh, out.spec.weekStart, out.spec.fiscalYearStartMonth, out.spec.nowDelay, out.spec.hideTimePicker]).toEqual(['auto', 'monday', 3, '1m', true])
    const back = settingsForm(out, 'private')
    expect([back.weekStart, back.fiscalYear, back.nowDelay, back.hideTimePicker]).toEqual(['monday', '3', '1m', true])
    const plain = applySettings(out, { ...back, weekStart: '', fiscalYear: '0', nowDelay: '', hideTimePicker: false })
    expect(['weekStart', 'fiscalYearStartMonth', 'nowDelay', 'hideTimePicker'].filter((k) => k in plain.spec)).toEqual([])
  })
})

describe('the zone offset', () => {
  it('reads as UTC+9, UTC-3:30 or UTC', () => {
    expect(offsetText(0)).toBe('UTC')
    expect(offsetText(9 * 3600)).toBe('UTC+9')
    expect(offsetText(-(3 * 3600 + 1800))).toBe('UTC-3:30')
    expect(offsetText(5 * 3600 + 2700)).toBe('UTC+5:45')
  })
})
