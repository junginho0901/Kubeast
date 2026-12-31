// How a number of a unit is written (Grafana's unit IDs and its valueFormats: toFixed, getDecimalsForValue, scaledUnits):
// the panels of the dashboards module (its format.ts) and the console's own screens that show such a number. The units
// are the rows of units.json.

import { formatMoment, knowsZone, writesFormat } from './momentFormat'
import table from './units.json'
import { clockText, durationText, fromNowText } from './unitTime'

export interface Formatted {
  text: string
  prefix?: string
  suffix?: string
  // the text is not a number: nothing is trimmed from it
  words?: true
}

/** Where and when a date is written: the dashboard's zone ("": the viewer's) and the moment "from now" is counted from. */
export interface At {
  zone?: string
  nowMs?: number
}

export const formattedText = (f: Formatted) => `${f.prefix ?? ''}${f.text}${f.suffix ?? ''}`

function decimalsFor(value: number): number {
  const abs = Math.abs(value)
  let dec = -Math.floor(Math.log(abs) / Math.LN10) + 1
  const magn = Math.pow(10, -dec)
  const norm = abs / magn
  if (norm > 2.25) ++dec
  if (value % 1 === 0) dec = 0
  return Math.max(0, dec)
}

export function toFixed(value: number, decimals?: number | null): string {
  if (!Number.isFinite(value)) return value.toLocaleString('en-US')
  const dec = decimals === null || decimals === undefined ? decimalsFor(value) : decimals
  if (value === 0) return value.toFixed(dec)
  const factor = dec ? Math.pow(10, Math.max(0, dec)) : 1
  const formatted = String(Math.round(value * factor) / factor)
  if (formatted.includes('e')) return formatted
  const point = formatted.indexOf('.')
  const precision = point === -1 ? 0 : formatted.length - point - 1
  if (precision < dec) return (precision ? formatted : `${formatted}.`) + String(factor).slice(1, dec - precision + 1)
  return formatted
}

type Formatter = (value: number, decimals?: number | null, at?: At) => Formatted

function scaled(factor: number, units: string[]): Formatter {
  return (value, decimals) => {
    if (!Number.isFinite(value)) return { text: value.toLocaleString('en-US') }
    const index = value === 0 ? 0 : Math.floor(Math.log(Math.abs(value)) / Math.log(factor))
    const at = Math.min(Math.max(index, 0), units.length - 1)
    return { text: toFixed(value / Math.pow(factor, at), decimals), suffix: units[at] }
  }
}

const SI = ['', 'k', 'M', 'G', 'T', 'P', 'E', 'Z', 'Y']
// the steps of SI from femto (step -5) up
const FINE_SI = ['f', 'p', 'n', 'µ', 'm', ...SI]
// The units a letter in front of is read as a step of, in si:. Anything else is a unit of its own that begins with such a
// letter (Pa, mol, min, PR): it is written whole, as before. The table's symbols are listed but R (PR, ER), and pH, PS and
// PF are units although H, S and F are listed.
const STEPPED_UNITS = new Set(['A', 'Ah', 'B', 'B/s', 'Bq', 'F', 'FLOPS', 'H', 'H/s', 'Hz', 'J', 'L', 'N', 'Pa', 'S', 'Sv', 'V', 'W', 'Wh', 'b', 'b/s', 'bps', 'eV', 'g', 'm', 's', 'Ω', 'VA', 'Nm', 'bar', 'Gy', 'Sv/h', 'Lm', 'Ci', 'rad', 'rem', 'C/kg', 'W-Min', 'p/s', 'cd'])
const WHOLE_UNITS = new Set(['pH', 'PS', 'PF'])
const IEC = ['', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei', 'Zi', 'Yi']
const decimalSI = (unit: string) => scaled(1000, SI.map((p) => ` ${p}${unit}`))
const binary = (unit: string) => scaled(1024, IEC.map((p) => ` ${p}${unit}`))
const count = (unit: string): Formatter => {
  const f = scaled(1000, ['', 'K', 'M', 'B', 'T'])
  return (v, d) => {
    const out = f(v, d)
    return { ...out, suffix: `${out.suffix ?? ''} ${unit}` }
  }
}
// a scale that keeps the unit's own step at zero and takes the step a value's size asks for, from the lowest one up
function stepped(base: number, prefixes: string[], low: number, unit: string, start: number): Formatter {
  return (value, decimals) => {
    if (!Number.isFinite(value)) return { text: value.toLocaleString('en-US') }
    // the added part keeps an exact power of the base on its own step
    const size = value === 0 ? 0 : Math.floor(Math.log(Math.abs(value)) / Math.log(base) + 1e-9)
    const at = Math.min(Math.max(size + start, low), low + prefixes.length - 1)
    return { text: toFixed(value / Math.pow(base, at - start), decimals), suffix: ` ${prefixes[at - low]}${unit}` }
  }
}
const fineSI = (unit: string, start = 0) => stepped(1000, FINE_SI, -5, unit, start)

// an amount of money: the symbol before or after it, K, M, B and T, the minus sign first
function currency(symbol: string, after = false): Formatter {
  const short = scaled(1000, ['', 'K', 'M', 'B', 'T'])
  return (v, d) => {
    const { text, suffix = '' } = short(Math.abs(v), d)
    const sign = v < 0 ? '-' : ''
    if (after) return { text: `${sign}${text}`, suffix: `${suffix}${symbol}` }
    return { text, prefix: `${sign}${symbol}`, ...(suffix ? { suffix } : {}) }
  }
}

// currency:financial:<symbol>[:suffix]: every digit of the amount, to one decimal
function financial(rest: string): Formatter {
  const after = rest.endsWith(':suffix')
  const symbol = after ? rest.slice(0, -':suffix'.length) : rest
  return (v, d) => {
    const text = v.toLocaleString('en-US', d === null || d === undefined ? { maximumFractionDigits: 1 } : { minimumFractionDigits: d, maximumFractionDigits: d })
    return after ? { text, suffix: symbol } : { text, prefix: symbol }
  }
}

// hexadecimal of the number as it would be written, its sign before the 0x
const hex = (lead: string): Formatter => (v, d) => {
  if (!Number.isFinite(v)) return { text: v.toLocaleString('en-US') }
  const n = Number(toFixed(v, d))
  return { text: `${n < 0 ? '-' : ''}${lead}${Math.abs(n).toString(16).toUpperCase()}` }
}

// comma-grouped number, always en-US, with the panel's decimals or at most three
const locale: Formatter = (v, d) => ({ text: Number.isFinite(v) ? v.toLocaleString('en-US', d === null || d === undefined ? { maximumFractionDigits: 3 } : { minimumFractionDigits: d, maximumFractionDigits: d }) : v.toLocaleString('en-US') })

function seconds(v: number, d?: number | null): Formatted {
  const a = Math.abs(v)
  if (v === 0) return { text: '0', suffix: ' s' }
  if (a < 0.000001) return { text: toFixed(v * 1e9, d), suffix: ' ns' }
  if (a < 0.001) return { text: toFixed(v * 1e6, d), suffix: ' µs' }
  if (a < 1) return { text: toFixed(v * 1e3, d), suffix: ' ms' }
  if (a < 60) return { text: toFixed(v, d), suffix: ' s' }
  if (a < 3600) return { text: toFixed(v / 60, d), suffix: ' min' }
  if (a < 86400) return { text: toFixed(v / 3600, d), suffix: ' hour' }
  if (a < 604800) return { text: toFixed(v / 86400, d), suffix: ' day' }
  if (a < 31536000) return { text: toFixed(v / 604800, d), suffix: ' week' }
  return { text: toFixed(v / 3.15569e7, d), suffix: ' year' }
}

/** A row of units.json: a unit by its Grafana ID, how it is worked out and what the list of units shows of it. */
export interface UnitRow {
  id: string
  name: string
  group: string
  kind: string
  // a value the unit's example is written from
  sample: number
  suffix?: string
  // the value is multiplied or divided by these before it is written
  mul?: number
  div?: number
  // the step of the scale the value is given in (1: kilo)
  start?: number
  // the words for zero and for any other value
  words?: string[]
  // a date's format
  format?: string
  // the value is in milliseconds, not seconds
  ms?: boolean
  // the shape of a clock, or how a number is written
  style?: string
  // a scale that keeps this unit's step at zero (and, in SI, goes below one)
  own?: boolean
  // the suffixes of a scale that is not SI's, a thousand apart
  steps?: string[]
  // a currency's symbol follows the number
  after?: boolean
  // the words of a duration are plural where the number is not one
  plural?: boolean
}

export const UNIT_ROWS = table.units as UnitRow[]
/** The ways a unit is written by hand. */
export const PREFIXES: readonly string[] = table.prefixes

const ISO = 'YYYY-MM-DD HH:mm:ss'
// a number no date can be made of stays the number
const dated = (v: number, text: () => string): Formatted => (Math.abs(v) <= 8.64e15 ? { text: text(), words: true } : { text: toFixed(v) })
const dateText = (v: number, format: string, at?: At): Formatted =>
  dated(v, () => formatMoment(v, writesFormat(format) && format !== '' ? format : ISO, at?.zone && knowsZone(at.zone) ? at.zone : ''))

const plural = (f: Formatted): Formatted =>
  /^ (min|hour|day|week|year)$/.test(f.suffix ?? '') && Math.abs(Number(f.text)) !== 1 ? { ...f, suffix: `${f.suffix}s` } : f

const fromStart = (f: Formatter, factor: number, start = 0): Formatter => (v, d) => f(v * factor ** start, d)

/** One function for each way of working a number out; a row's arguments make it the unit's. */
export const KINDS: Record<string, (row: UnitRow) => Formatter> = {
  plain: () => (v, d) => ({ text: toFixed(v, d) }),
  fixed: ({ suffix = '', mul = 1 }) => (v, d) => ({ text: toFixed(v * mul, d), suffix }),
  si: ({ suffix = '', start, own }) => (own ? fineSI(suffix, start) : fromStart(decimalSI(suffix), 1000, start)),
  iec: ({ suffix = '', start, own }) => (own ? stepped(1024, IEC, 0, suffix, start ?? 0) : fromStart(binary(suffix), 1024, start)),
  steps: ({ steps = [] }) => scaled(1000, steps),
  currency: ({ suffix = '', after }) => currency(suffix, after),
  count: ({ suffix = '' }) => count(suffix),
  short: () => scaled(1000, ['', ' K', ' Mil', ' Bil', ' Tri', ' Quadr', ' Quint', ' Sext', ' Sept']),
  number: ({ style }) => {
    if (style === 'hex') return hex('')
    if (style === 'hex0x') return hex('0x')
    // every decimal the number has
    if (style === 'string') return (v, d) => ({ text: d === null || d === undefined ? String(v) : toFixed(v, d) })
    if (style === 'sci') return (v, d) => ({ text: v.toExponential(d ?? undefined) })
    return locale
  },
  seconds: ({ mul = 1, div = 1, plural: many }) => (v, d) => {
    const out = seconds((v * mul) / div, d)
    return many ? plural(out) : out
  },
  date: ({ format = ISO }) => (v, _d, at) => dateText(v, format, at),
  fromNow: () => (v, _d, at) => dated(v, () => fromNowText(v, at?.nowMs ?? Date.now())),
  durationText: ({ ms }) => (v) => (Number.isFinite(v) ? { text: durationText(ms ? v : v * 1000, ms ? 'milliseconds' : 'seconds'), words: true } : { text: toFixed(v) }),
  clock: ({ style = 'hms', ms }) => (v) => (Number.isFinite(v) ? { text: clockText(style, ms ? v : v * 1000), words: true } : { text: toFixed(v) }),
  bool: ({ words = [] }) => (v) => ({ text: words[v === 0 ? 0 : 1] }),
}

// a map: a unit's text may be the name of anything an object is born with
const UNITS = new Map(UNIT_ROWS.map((row) => [row.id, KINDS[row.kind](row)]))
const NONE = UNITS.get('none')!

const kindOf = new Map(UNIT_ROWS.map((row) => [row.id, row]))

/** Whether a unit writes a date, which reads by the zone. */
export function isDateUnit(unit: string): boolean {
  const kind = kindOf.get(unit)?.kind
  return kind === 'date' || kind === 'fromNow' || unit.startsWith('time:')
}

export const isFromNow = (unit: string): boolean => kindOf.get(unit)?.kind === 'fromNow'

/** Whether a unit writes a date, a duration or a clock that a CSV keeps as shown: a reader cannot tell the number from it. */
export function isShownUnit(unit: string): boolean {
  const row = kindOf.get(unit)
  return isDateUnit(unit) || row?.kind === 'durationText' || row?.kind === 'clock' || row?.plural === true
}

/** A value written in its Grafana unit; a unit not converted here is written after the number, so it does not read as a plain one. */
export function formatValue(value: number | null | undefined, unit?: string, decimals?: number | null, at?: At): Formatted {
  if (value === null || value === undefined || Number.isNaN(value)) return { text: '-' }
  const u = unit ?? ''
  if (u.startsWith('suffix:')) return { text: toFixed(value, decimals), suffix: u.slice(7) }
  if (u.startsWith('prefix:')) return { text: toFixed(value, decimals), prefix: u.slice(7) }
  if (u.startsWith('si:')) {
    // a first letter that is an SI prefix before a unit's symbol is the step the value is given in
    const own = u.slice(3)
    const step = STEPPED_UNITS.has(own.slice(1)) && !WHOLE_UNITS.has(own) ? FINE_SI.indexOf(own[0]) : -1
    return step >= 0 ? fineSI(own.slice(1), step - 5)(value, decimals) : decimalSI(own)(value, decimals)
  }
  if (u.startsWith('currency:financial:')) return financial(u.slice(19))(value, decimals)
  if (u.startsWith('currency:')) return currency(u.slice(9))(value, decimals)
  if (u.startsWith('count:')) return count(u.slice(6))(value, decimals)
  if (u.startsWith('time:')) return dateText(value, u.slice(5), at)
  const known = u === '' ? NONE : UNITS.get(u)
  if (known) return known(value, decimals, at)
  return { text: toFixed(value, decimals), suffix: ` ${u}` }
}
