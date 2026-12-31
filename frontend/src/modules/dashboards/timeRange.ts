// A dashboard's time range and refresh, as Grafana writes them: `now-6h` … `now`, a rounding (`now/d`), an absolute
// time (ISO or milliseconds since 1970), and a refresh of at least 10 s (the model's MinRefreshSeconds).

import { utcOffsetSec } from './layout'
import { KIOSK_MIN_REFRESH_SECONDS, MIN_REFRESH_SECONDS } from './model'
import { personStorage } from '@/services/personStorage'

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }

/** What a range's rounding and steps read besides the zone: the first day of a week and the month a fiscal year starts. */
export interface TimeOptions {
  // saturday, sunday or monday; '' is sunday
  weekStart?: string
  // 0 January … 11 December
  fiscalYearStartMonth?: number
}

const WEEK_START_DAY: Record<string, number> = { sunday: 0, monday: 1, saturday: 6 }

// The offset of the zone from UTC in seconds at a time: 0 for utc, the browser's for browser or none, else the named zone's.
const offsetMs = (zone: string, atMs: number): number => utcOffsetSec(zone, atMs) * 1000

// A time as the wall clock of the zone shows it, read through the UTC getters of the returned date.
const wallOf = (ms: number, zone: string): Date => new Date(ms + offsetMs(zone, ms))

// The instant at which the zone's wall clock shows the (UTC-read) date; across a change of offset the later offset wins.
function instantOf(wall: Date, zone: string): number {
  const w = wall.getTime()
  const guess = w - offsetMs(zone, w - offsetMs(zone, w))
  return w - offsetMs(zone, guess)
}

// The number of months a unit's step is (a quarter and a fiscal quarter 3, a year and a fiscal year 12).
const STEP_MONTHS: Record<string, number> = { M: 1, Q: 3, fQ: 3, y: 12, fy: 12 }

// Start (or, rounding up, end) of the unit holding t, in the zone: calendar arithmetic on its wall clock.
function roundTo(tMs: number, unit: string, up: boolean, zone: string, opts: TimeOptions): number {
  const d = wallOf(tMs, zone)
  const [y, mo, da, mi, s] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCMinutes(), d.getUTCSeconds()]
  const fm = Math.min(Math.max(Math.trunc(opts.fiscalYearStartMonth ?? 0), 0), 11)
  // months since the fiscal year began
  const into = (mo - fm + 12) % 12
  let start: number
  switch (unit) {
    case 'y': start = Date.UTC(y, 0, 1); break
    case 'Q': start = Date.UTC(y, mo - (mo % 3), 1); break
    case 'fy': start = Date.UTC(y, mo - into, 1); break
    case 'fQ': start = Date.UTC(y, mo - (into % 3), 1); break
    case 'M': start = Date.UTC(y, mo, 1); break
    case 'w': start = Date.UTC(y, mo, da - ((d.getUTCDay() - (WEEK_START_DAY[opts.weekStart ?? ''] ?? 0) + 7) % 7)); break
    case 'd': start = Date.UTC(y, mo, da); break
    // an hour, minute or second starts where its own offset puts it: a wall-clock hour that comes twice is two hours
    case 'h': return partStart(tMs, (mi * 60 + s) * 1000 + d.getUTCMilliseconds(), unit, up)
    case 'm': return partStart(tMs, s * 1000 + d.getUTCMilliseconds(), unit, up)
    case 's': return partStart(tMs, d.getUTCMilliseconds(), unit, up)
    default: return tMs
  }
  const from = instantOf(new Date(start), zone)
  if (!up) return from
  // the next unit's start, found again: a day that begins at 01:00 (its midnight skipped) must not end at 01:00 too
  return roundTo(addUnit(from, unit, 1, zone), unit, false, zone, opts) - 1
}

const partStart = (tMs: number, past: number, unit: string, up: boolean): number => (up ? tMs - past + UNIT_MS[unit] - 1 : tMs - past)

// A time moved by n units: a day, week, month, quarter or year on the wall clock of the zone (a day of 23 or 25 hours
// where the clocks change), the other units by their length.
function addUnit(tMs: number, unit: string, n: number, zone: string): number {
  const months = STEP_MONTHS[unit]
  const days = unit === 'd' ? n : unit === 'w' ? 7 * n : 0
  if (months || days) {
    const d = wallOf(tMs, zone)
    if (months) {
      // a month before 31 December is November: the day is cut to the month's last one, not carried into the next
      const day = d.getUTCDate()
      d.setUTCDate(1)
      d.setUTCMonth(d.getUTCMonth() + months * n)
      d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()))
    } else d.setUTCDate(d.getUTCDate() + days)
    return instantOf(d, zone)
  }
  return tMs + n * UNIT_MS[unit]
}

/**
 * A time of the range in milliseconds, or null when it does not read: `now` with whole-unit steps and roundings
 * (Grafana datemath, units s m h d w M y), an ISO time, or a number of milliseconds. roundUp: the end of the range,
 * which a rounding takes to the end of its unit.
 */
export function parseTime(text: string, nowMs: number, roundUp = false, timezone = '', opts: TimeOptions = {}): number | null {
  const s = (text ?? '').trim()
  if (!s) return null
  if (s.startsWith('now')) {
    let t = nowMs
    let rest = s.slice(3)
    while (rest) {
      const m = /^([+-])(\d*)(fy|fQ|[smhdwMyQ])|^\/(fy|fQ|[smhdwMyQ])/.exec(rest)
      if (!m) return null
      if (m[4]) {
        t = roundTo(t, m[4], roundUp, timezone, opts)
      } else {
        const n = (m[2] === '' ? 1 : parseInt(m[2], 10)) * (m[1] === '-' ? -1 : 1)
        t = addUnit(t, m[3], n, timezone)
      }
      rest = rest.slice(m[0].length)
    }
    return t
  }
  if (/^\d+$/.test(s)) return parseInt(s, 10)
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : t
}

export interface ResolvedRange {
  fromMs: number
  toMs: number
  // the range names now: a refresh moves it
  relative: boolean
}

export function resolveRange(range: { from: string; to: string }, nowMs: number, timezone = '', opts: TimeOptions = {}): ResolvedRange | null {
  const fromMs = parseTime(range.from, nowMs, false, timezone, opts)
  const toMs = parseTime(range.to, nowMs, true, timezone, opts)
  if (fromMs === null || toMs === null || toMs <= fromMs) return null
  return { fromMs, toMs, relative: range.from.trim().startsWith('now') || range.to.trim().startsWith('now') }
}

// The ranges the time picker offers (Grafana's quick ranges up to 30 days); a dashboard's own range comes first.
export const QUICK_RANGES = ['5m', '15m', '30m', '1h', '3h', '6h', '12h', '24h', '2d', '7d', '30d', '6M', '1y', '2y'].map((d) => ({ from: `now-${d}`, to: 'now', key: d }))

// The calendar ranges (Grafana's Today so far, Yesterday, This week so far …): a rounding of now to the unit, so each
// one is the day, week, month or year as the time zone of the view has it.
export const CALENDAR_RANGES = [
  { key: 'today', from: 'now/d', to: 'now/d' },
  { key: 'todaySoFar', from: 'now/d', to: 'now' },
  { key: 'yesterday', from: 'now-1d/d', to: 'now-1d/d' },
  { key: 'thisWeek', from: 'now/w', to: 'now/w' },
  { key: 'thisWeekSoFar', from: 'now/w', to: 'now' },
  { key: 'previousWeek', from: 'now-1w/w', to: 'now-1w/w' },
  { key: 'thisMonth', from: 'now/M', to: 'now/M' },
  { key: 'thisMonthSoFar', from: 'now/M', to: 'now' },
  { key: 'previousMonth', from: 'now-1M/M', to: 'now-1M/M' },
  { key: 'thisYear', from: 'now/y', to: 'now/y' },
  { key: 'thisYearSoFar', from: 'now/y', to: 'now' },
  { key: 'previousYear', from: 'now-1y/y', to: 'now-1y/y' },
]

// The fiscal ranges, offered only to a dashboard whose fiscal year does not start in January (the list stays short).
export const FISCAL_RANGES = [
  { key: 'thisFiscalYear', from: 'now/fy', to: 'now/fy' },
  { key: 'thisFiscalYearSoFar', from: 'now/fy', to: 'now' },
  { key: 'previousFiscalYear', from: 'now-1fy/fy', to: 'now-1fy/fy' },
  { key: 'thisFiscalQuarter', from: 'now/fQ', to: 'now/fQ' },
  { key: 'thisFiscalQuarterSoFar', from: 'now/fQ', to: 'now' },
  { key: 'previousFiscalQuarter', from: 'now-1fQ/fQ', to: 'now-1fQ/fQ' },
]

/** The calendar ranges the picker lists: the fiscal ones too where the fiscal year does not start in January. */
export const calendarRanges = (fiscalYearStartMonth = 0): { key: string; from: string; to: string }[] =>
  fiscalYearStartMonth > 0 ? [...CALENDAR_RANGES, ...FISCAL_RANGES] : CALENDAR_RANGES

// The refresh choices: off, Auto (by the range), then 10 s and up (nothing below the 10 s floor).
export const REFRESH_CHOICES = ['', 'auto', '10s', '30s', '1m', '5m', '15m', '30m', '1h']

const AUTO_STEPS = [10, 30, 60, 300, 900, 1800, 3600]
const AUTO_POINTS = 120

/** The refresh Auto means for a range of this length: the span over about 120 steps, rounded up to a usual choice, 10 s to 1 h. */
export function autoRefreshSeconds(spanMs: number): number {
  const want = Math.max(spanMs, 0) / 1000 / AUTO_POINTS
  return AUTO_STEPS.find((s) => s >= want) ?? AUTO_STEPS[AUTO_STEPS.length - 1]
}

/** A duration such as 30s or 1m in milliseconds (the now delay), 0 for none or one that does not read. */
export function delayMs(text: string | undefined): number {
  const m = /^(\d+)(s|m|h|d)$/.exec((text ?? '').trim())
  return m ? parseInt(m[1], 10) * UNIT_MS[m[2]] : 0
}

/** What a dashboard's spec says of its time: the week start, the fiscal year's first month and the now delay. */
export interface SpecTime extends TimeOptions {
  nowDelay?: string
}

/** The range as the view and the panel editor's preview work it out: the delay taken off now, the week start and fiscal year in the roundings. */
export function resolveSpecRange(range: { from: string; to: string }, nowMs: number, timezone: string, spec: SpecTime = {}): ResolvedRange | null {
  return resolveRange(range, nowMs - delayMs(spec.nowDelay), timezone, { weekStart: spec.weekStart, fiscalYearStartMonth: spec.fiscalYearStartMonth })
}

/** A number of seconds as the refresh text of it: 30s, 15m, 1h. */
export const secondsText = (sec: number): string => (sec % 3600 === 0 ? `${sec / 3600}h` : sec % 60 === 0 ? `${sec / 60}m` : `${sec}s`)

/** An offset in seconds as UTC+9, UTC-3:30 or UTC. */
export function offsetText(sec: number): string {
  if (sec === 0) return 'UTC'
  const abs = Math.abs(sec)
  const h = Math.floor(abs / 3600)
  const m = Math.round((abs % 3600) / 60)
  return `UTC${sec < 0 ? '-' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`
}

/** Whether a time zone name is one the browser knows ('' and browser and utc are); a made-up one in an address is not. */
export function validZone(zone: string): boolean {
  if (zone === '' || zone === 'browser' || zone === 'utc') return true
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/** Whether the view's refresh ticks: an interval is set, the tab is shown, the viewer has not paused it and the range names now. */
export const refreshTicks = (s: { refreshSecs: number; shown: boolean; paused: boolean; relative: boolean }): boolean => s.refreshSecs > 0 && s.shown && !s.paused && s.relative

/** Whether the list panels ask again on their own: only while the dashboard's refresh is set and not paused. */
export const panelsLive = (refreshSecs: number, paused: boolean): boolean => refreshSecs > 0 && !paused

// the second part of a dashboard query key, by what the Refresh button asks again: the queries, logs and variables, and
// the panels that read a console route for themselves (their own timer is off when the refresh is off)
const REFRESH_PRESS_PARTS = ['query', 'logs', 'variable', 'variables', 'alertlist', 'dashlist', 'recent', 'annolist', 'nodegraph', 'issues', 'annotations', 'annotation-queries', 'notes', 'alert-lane']

/**
 * The end of a relative range rounded to a unit that has passed (`to` with a "/", such as "yesterday"), else 0. Such a
 * range is read on no timer and yet moves when the next unit begins, so what is read for it takes this end into its key.
 */
export const endedRangeEnd = (relative: boolean, to: string, toMs: number, nowMs: number): number =>
  relative && to.includes('/') && toMs <= nowMs - 60_000 ? toMs : 0

/**
 * Whether what a dashboard reads beside its panels (annotations, notes, the alert lane) is read again on a timer: the
 * refresh runs and the range still moves or has not ended (a range that ended over a minute ago gets nothing new, a
 * relative one rounded to a past unit such as "yesterday", `to` with a "/", too).
 */
export const marksLive = (refreshSecs: number, paused: boolean, relative: boolean, toMs: number, nowMs: number, to = ''): boolean =>
  panelsLive(refreshSecs, paused) && ((relative && !to.includes('/')) || toMs > nowMs - 60_000)

/** Whether a press on Refresh reads a query of this key again. */
export const refreshedOnPress = (queryKey: readonly unknown[]): boolean => queryKey[0] === 'dashboards' && REFRESH_PRESS_PARTS.includes(String(queryKey[1]))

/** A refresh in seconds: 0 when off or unreadable, never below 10 s; auto takes the length of the range (spanMs). */
export function refreshSeconds(refresh: string | undefined, spanMs = 0): number {
  if ((refresh ?? '').trim() === 'auto') return spanMs > 0 ? autoRefreshSeconds(spanMs) : 0
  const m = /^(\d+)([smhd])$/.exec((refresh ?? '').trim())
  if (!m) return 0
  const secs = parseInt(m[1], 10) * ({ s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]]
  if (secs <= 0) return 0
  return Math.max(MIN_REFRESH_SECONDS, secs)
}

/** A refresh in seconds as a kiosk runs it: refreshSeconds, never below 30 s; 0 stays 0 (off or unreadable). */
export function kioskRefreshSeconds(refresh: string | undefined, spanMs = 0): number {
  const secs = refreshSeconds(refresh, spanMs)
  return secs > 0 ? Math.max(KIOSK_MIN_REFRESH_SECONDS, secs) : 0
}

/** Whether a kiosk raised the refresh the dashboard asks for to the kiosk's floor. */
export const kioskRaisedRefresh = (refresh: string | undefined, spanMs: number): boolean => kioskRefreshSeconds(refresh, spanMs) > refreshSeconds(refresh, spanMs)

/**
 * What a view says of a refresh the kiosk raised: the chat is told the one that runs, and the line about it shows only while
 * something refreshes (a range with both ends fixed does not).
 */
export const kioskRefreshSays = (raised: boolean, refresh: string, secs: number, relative: boolean): { told: string; line: boolean } =>
  ({ told: raised ? `${secs}s` : refresh, line: raised && relative })

/** A range as the view keeps it: the two times as written. */
export interface RangeText {
  from: string
  to: string
}

/** The quick range of a range (Last 6 hours …), or null for any other. */
export const quickOf = (range: RangeText): { from: string; to: string; key: string } | null => QUICK_RANGES.find((q) => q.from === range.from && q.to === range.to) ?? null

/** The calendar range of a range (Today so far, Previous month …), or null for any other. */
export const calendarOf = (range: RangeText): { from: string; to: string; key: string } | null => [...CALENDAR_RANGES, ...FISCAL_RANGES].find((q) => q.from === range.from && q.to === range.to) ?? null

export const RECENT_MAX = 5

/** The recent ranges with this one first and once, at most RECENT_MAX; a quick range is not kept (the list holds it). */
export function withRecent(list: RangeText[], range: RangeText): RangeText[] {
  if (quickOf(range) || calendarOf(range)) return list
  return [range, ...list.filter((r) => r.from !== range.from || r.to !== range.to)].slice(0, RECENT_MAX)
}

const RECENT_KEY = 'kubeast.dashboards.recentRanges'

/** The recent ranges kept in this browser (nothing where storage is off or holds something else). */
export function loadRecent(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined' ? undefined : personStorage): RangeText[] {
  try {
    const raw = JSON.parse(storage?.getItem(RECENT_KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw.filter((r): r is RangeText => !!r && typeof r.from === 'string' && typeof r.to === 'string').slice(0, RECENT_MAX)
  } catch {
    return []
  }
}

export function saveRecent(list: RangeText[], storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage === 'undefined' ? undefined : personStorage): void {
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)))
  } catch {
    // storage full or off: the list is only a convenience
  }
}

/** Why a typed range cannot be used: a time that does not read, or an end that is not after the start; null when it reads. */
export function rangeProblem(range: RangeText, nowMs: number, timezone = '', opts: TimeOptions = {}): 'from' | 'to' | 'order' | null {
  if (parseTime(range.from, nowMs, false, timezone, opts) === null) return 'from'
  if (parseTime(range.to, nowMs, true, timezone, opts) === null) return 'to'
  return resolveRange(range, nowMs, timezone, opts) === null ? 'order' : null
}

/** The time zones the picker offers: the browser's, UTC, and the dashboard's own when it names another. */
export function zoneChoices(own: string | undefined): string[] {
  return [...new Set(['browser', 'utc', ...(own && own !== '' ? [own] : [])])]
}

// A window's width: milliseconds, or steps such as 90s, 1h, 1h30m, 2d (s, m, h, d, w); null when it is neither or not above 0.
function windowMs(text: string): number | null {
  const t = text.trim()
  if (/^\d{1,15}$/.test(t)) return Number(t) > 0 ? Number(t) : null
  if (!/^(\d+(\.\d+)?[smhdw])+$/.test(t)) return null
  let total = 0
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)([smhdw])/g)) total += Number(m[1]) * UNIT_MS[m[2]]
  return total > 0 ? total : null
}

/** The range an address names: from and to as they are, else `time` (the centre, in milliseconds) with `time.window` (its width), else the dashboard's own. A from or to beside them wins. */
export function rangeFromParams(params: URLSearchParams, own: { from: string; to: string }): { from: string; to: string } {
  let from = params.get('from')
  let to = params.get('to')
  const centre = params.get('time')
  const width = params.get('time.window')
  if (from === null && to === null && centre !== null && width !== null && /^\d{1,15}$/.test(centre)) {
    const w = windowMs(width)
    if (w !== null) {
      const c = Number(centre)
      from = String(Math.max(0, Math.round(c - w / 2)))
      to = String(Math.round(c + w / 2))
    }
  }
  return { from: from ?? own.from, to: to ?? own.to }
}

/** The refresh choices with the dashboard's own first when it is none of the usual (the 10 s floor stays in refreshSeconds). */
export const refreshChoices = (refresh: string): string[] => [...new Set([...(refresh && !REFRESH_CHOICES.includes(refresh) ? [refresh] : []), ...REFRESH_CHOICES])]
