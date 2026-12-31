// Writes a time as the date-format strings of moment.js do (the format a date unit, a formatTime or a convert-to-text
// step is given), in the zone asked for, for the tokens below. A format that holds a token this does not write is said
// by `writesFormat`, so the step that was given it does not run.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

// every token moment knows, longest first, then a bracketed text, then any one character
const TOKEN = /\[[^[]*\]|Mo|MMMM|MMM|MM|M|Qo|Q|DDDD|DDDo|DDD|Do|DD|D|dddd|ddd|dd|do|d|e|E|Wo|WW|W|wo|ww|w|YYYYYY|YYYYY|YYYY|YY|Y|gggg|gg|GGGG|GG|A|a|HH|H|hh|h|kk|k|mm|m|ss|s|S{1,9}|X|x|zz|z|ZZ|Z|LTS|LT|LLLL|LLL|LL|L|llll|lll|ll|l|./g

const WRITTEN = new Set(['MMMM', 'MMM', 'MM', 'M', 'DD', 'D', 'dddd', 'ddd', 'YYYY', 'YY', 'A', 'a', 'HH', 'H', 'hh', 'h', 'mm', 'm', 'ss', 's', 'X', 'x', 'ZZ', 'Z'])

// the letters that start a token of moment's
const STARTS = /^[MQDdeEWwYgGAaHhkmsSXxzZLl]/

/** Whether every token of the format is one this writes (a token of moment's that it does not is not). */
export function writesFormat(format: string): boolean {
  return (format.match(TOKEN) ?? []).every((t) => t.startsWith('[') || !STARTS.test(t) || WRITTEN.has(t) || /^S{1,9}$/.test(t))
}

const p = (n: number, w = 2): string => String(Math.trunc(Math.abs(n))).padStart(w, '0')

// asked for every date a table writes: each name is looked up once
const known = new Map<string, boolean>()

/** Whether a zone option is one this writes: empty, browser, utc or a name the browser knows. */
export function knowsZone(zone: string): boolean {
  if (zone === '' || zone === 'browser' || zone === 'utc') return true
  let is = known.get(zone)
  if (is === undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone })
      is = true
    } catch {
      is = false
    }
    known.set(zone, is)
  }
  return is
}

// making one takes far longer than reading it, and a table writes a date in every row
const clocks = new Map<string, Intl.DateTimeFormat>()
function clockIn(timeZone: string): Intl.DateTimeFormat {
  let f = clocks.get(timeZone)
  if (!f) clocks.set(timeZone, (f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })))
  return f
}

// the clock of the instant in the zone, as the getters of a local Date give it
function clockOf(ms: number, zone: string): { getFullYear(): number; getMonth(): number; getDate(): number; getDay(): number; getHours(): number; getMinutes(): number; getSeconds(): number; getMilliseconds(): number; offsetMin: number } {
  if (zone === '' || zone === 'browser') {
    const d = new Date(ms)
    return { getFullYear: () => d.getFullYear(), getMonth: () => d.getMonth(), getDate: () => d.getDate(), getDay: () => d.getDay(), getHours: () => d.getHours(), getMinutes: () => d.getMinutes(), getSeconds: () => d.getSeconds(), getMilliseconds: () => d.getMilliseconds(), offsetMin: -d.getTimezoneOffset() }
  }
  const tz = zone === 'utc' ? 'UTC' : zone
  const parts = clockIn(tz).formatToParts(new Date(ms))
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  // Date.UTC reads a year under 100 as one of the 1900s: the year is set apart
  const wall = new Date(0)
  wall.setUTCFullYear(n('year'), n('month') - 1, n('day'))
  wall.setUTCHours(n('hour'), n('minute'), n('second'), 0)
  const asUtc = wall.getTime()
  const whole = Math.floor(ms / 1000) * 1000
  return {
    getFullYear: () => wall.getUTCFullYear(), getMonth: () => wall.getUTCMonth(), getDate: () => wall.getUTCDate(), getDay: () => wall.getUTCDay(), getHours: () => wall.getUTCHours(),
    getMinutes: () => wall.getUTCMinutes(), getSeconds: () => wall.getUTCSeconds(), getMilliseconds: () => ms - whole, offsetMin: Math.round((asUtc - whole) / 60000),
  }
}

/** The time (ms) written in the format, in the zone ("" or browser: the viewer's). */
export function formatMoment(ms: number, format: string, zone = ''): string {
  const d = clockOf(ms, zone)
  const h12 = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12
  const off = d.offsetMin
  const offsetText = (colon: boolean) => `${off >= 0 ? '+' : '-'}${p(off / 60)}${colon ? ':' : ''}${p(off % 60)}`
  return (format.match(TOKEN) ?? []).map((t) => {
    if (t.startsWith('[') && t.endsWith(']')) return t.slice(1, -1)
    switch (t) {
      case 'YYYY': return p(d.getFullYear(), 4)
      case 'YY': return p(d.getFullYear() % 100)
      case 'MMMM': return MONTHS[d.getMonth()]
      case 'MMM': return MONTHS[d.getMonth()].slice(0, 3)
      case 'MM': return p(d.getMonth() + 1)
      case 'M': return String(d.getMonth() + 1)
      case 'DD': return p(d.getDate())
      case 'D': return String(d.getDate())
      case 'dddd': return DAYS[d.getDay()]
      case 'ddd': return DAYS[d.getDay()].slice(0, 3)
      case 'HH': return p(d.getHours())
      case 'H': return String(d.getHours())
      case 'hh': return p(h12)
      case 'h': return String(h12)
      case 'mm': return p(d.getMinutes())
      case 'm': return String(d.getMinutes())
      case 'ss': return p(d.getSeconds())
      case 's': return String(d.getSeconds())
      case 'A': return d.getHours() < 12 ? 'AM' : 'PM'
      case 'a': return d.getHours() < 12 ? 'am' : 'pm'
      case 'X': return String(Math.floor(ms / 1000))
      case 'x': return String(ms)
      case 'ZZ': return offsetText(false)
      case 'Z': return offsetText(true)
      default:
        if (/^S{1,9}$/.test(t)) return p(d.getMilliseconds(), 3).padEnd(t.length, '0').slice(0, t.length)
        return t
    }
  }).join('')
}
