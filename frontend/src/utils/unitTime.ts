// How the units of times and durations are written: the words and shapes a Grafana screen shows for them, and for how
// long ago a time was the bounds of Moment.js (https://momentjs.com/docs/#/displaying/fromnow/).

const DAY = 86_400_000

/** A time (ms) as how long before or after `nowMs` it is, in Moment.js's words. */
export function fromNowText(ms: number, nowMs: number): string {
  const diff = ms - nowMs
  const abs = Math.abs(diff)
  const s = Math.round(abs / 1000)
  const m = Math.round(abs / 60_000)
  const h = Math.round(abs / 3_600_000)
  const d = Math.round(abs / DAY)
  // a month and a year of the Gregorian calendar on average
  const months = Math.round(abs / DAY / 30.4369)
  const years = Math.round(abs / DAY / 365.2425)
  const words =
    s <= 44 ? 'a few seconds'
    : m <= 1 ? 'a minute'
    : m < 45 ? `${m} minutes`
    : h <= 1 ? 'an hour'
    : h < 22 ? `${h} hours`
    : d <= 1 ? 'a day'
    : d < 26 ? `${d} days`
    : months <= 1 ? 'a month'
    : months < 11 ? `${months} months`
    : years <= 1 ? 'a year'
    : `${years} years`
  return diff > 0 ? `in ${words}` : `${words} ago`
}

const SIZES: [number, string][] = [[365 * DAY, 'year'], [2_628_000_000, 'month'], [7 * DAY, 'week'], [DAY, 'day'], [3_600_000, 'hour'], [60_000, 'minute'], [1000, 'second'], [1, 'millisecond']]

/** A duration (ms) as its largest whole unit alone; `zero` is what no time at all reads. */
export function durationText(ms: number, zero: 'seconds' | 'milliseconds'): string {
  const abs = Math.abs(ms)
  const hit = SIZES.find(([size]) => abs >= size)
  if (!hit) return `0 ${abs === 0 ? zero : 'milliseconds'}`
  const n = Math.floor(abs / hit[0])
  return `${n} ${hit[1]}${n === 1 ? '' : 's'}${ms < 0 ? ' ago' : ''}`
}

const two = (n: number) => String(n).padStart(2, '0')
const hms = (s: number) => `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`

/** A duration (ms) as a clock: `hms` (hh:mm:ss), `dhms` (days apart) or `clock` (1h:01m:01s:000ms). */
export function clockText(style: string, ms: number): string {
  // a product of a decimal number is not exact: 100.456 s is 100456 ms, not 100455.999...
  const total = Math.floor(Number(Math.abs(ms).toPrecision(15)))
  if (style === 'clock') {
    const h = Math.floor(total / 3_600_000)
    const m = Math.floor(total / 60_000) % 60
    const s = Math.floor(total / 1000) % 60
    const parts = [h > 0 ? `${h}h` : '', h > 0 || m > 0 ? `${two(m)}m` : '', total >= 1000 ? `${two(s)}s` : '', `${String(total % 1000).padStart(3, '0')}ms`]
    return `${ms < 0 && total > 0 ? '-' : ''}${parts.filter(Boolean).join(':')}`
  }
  const secs = Math.floor(total / 1000)
  const days = Math.floor(secs / 86_400)
  const text = style === 'dhms' && days > 0 ? `${days} d ${hms(secs % 86_400)}` : hms(secs)
  return `${text}${ms < 0 && secs > 0 ? ' ago' : ''}`
}
