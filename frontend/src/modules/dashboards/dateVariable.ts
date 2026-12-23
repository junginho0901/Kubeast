// A date variable: one day, picked on a calendar (or today), written as the dashboard's text wants it. The day is kept
// as YYYY-MM-DD; ext.format says how it is written (YYYY YY MMMM MMM MM M DD D dddd ddd, X for the unix seconds and x for the
// milliseconds of the day's start) and ext.timezone which zone today and that start are read in ("" the browser's).

export const DEFAULT_DATE_FORMAT = 'YYYY-MM-DD'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** Whether text is a real calendar day written YYYY-MM-DD. */
export function isDay(text: string): boolean {
  const m = DAY.exec(text)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

/** Whether a zone name is one this browser knows ("" is the browser's own). */
export function validZone(zone: string): boolean {
  if (zone === '') return true
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

function zoneOpt(zone: string): Intl.DateTimeFormatOptions {
  return zone && validZone(zone) ? { timeZone: zone } : {}
}

/** The day nowMs falls on in the zone. */
export function todayIn(zone: string, nowMs: number): string {
  const parts = new Intl.DateTimeFormat('en-US', { ...zoneOpt(zone), year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(nowMs))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

// How far the zone is ahead of UTC at an instant.
function offsetMs(zone: string, atMs: number): number {
  if (!zone || !validZone(zone)) return -new Date(atMs).getTimezoneOffset() * 60000
  const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(atMs))
  const n = (type: string) => Number(p.find((x) => x.type === type)?.value)
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(atMs / 1000) * 1000
}

/** The instant the day starts in the zone. */
export function dayStartMs(day: string, zone: string): number {
  const m = DAY.exec(day)
  if (!m) return NaN
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  let start = asUtc - offsetMs(zone, asUtc)
  start = asUtc - offsetMs(zone, start) // the zone's offset at that day's start, not at its UTC midnight
  // a zone that skips midnight (clocks forward at 00:00) has the day start at the first hour that is on that day
  for (let i = 0; i < 3 && todayIn(zone, start) < day; i++) start += 3600000
  return start
}

/** The day written in the format; an unknown letter stays as it is. */
export function formatDay(day: string, format: string, zone = ''): string {
  const m = DAY.exec(day)
  if (!m) return ''
  const [y, mo, d] = [m[1], m[2], m[3]]
  return (format || DEFAULT_DATE_FORMAT).replace(/MMMM|MMM|dddd|ddd|YYYY|YY|MM|M|DD|D|X|x/g, (token) => {
    switch (token) {
      case 'MMMM': return MONTHS[Number(mo) - 1]
      case 'MMM': return MONTHS[Number(mo) - 1].slice(0, 3)
      case 'dddd': return DAYS[new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).getUTCDay()]
      case 'ddd': return DAYS[new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).getUTCDay()].slice(0, 3)
      case 'YYYY': return y
      case 'YY': return y.slice(2)
      case 'MM': return mo
      case 'M': return String(Number(mo))
      case 'DD': return d
      case 'D': return String(Number(d))
      case 'X': return String(Math.floor(dayStartMs(day, zone) / 1000))
      default: return String(dayStartMs(day, zone))
    }
  })
}
