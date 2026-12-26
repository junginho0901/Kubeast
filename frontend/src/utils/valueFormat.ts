// How a number of a unit is written (Grafana's unit IDs and its valueFormats: toFixed, getDecimalsForValue, scaledUnits):
// the panels of the dashboards module (its format.ts) and the console's own screens that show such a number.

export interface Formatted {
  text: string
  prefix?: string
  suffix?: string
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

type Formatter = (value: number, decimals?: number | null) => Formatted

function scaled(factor: number, units: string[]): Formatter {
  return (value, decimals) => {
    if (!Number.isFinite(value)) return { text: value.toLocaleString('en-US') }
    const index = value === 0 ? 0 : Math.floor(Math.log(Math.abs(value)) / Math.log(factor))
    const at = Math.min(Math.max(index, 0), units.length - 1)
    return { text: toFixed(value / Math.pow(factor, at), decimals), suffix: units[at] }
  }
}

const SI = ['', 'k', 'M', 'G', 'T', 'P', 'E', 'Z', 'Y']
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
// comma-grouped number, always en-US, with the panel's decimals or at most three
const locale: Formatter = (v, d) => ({ text: Number.isFinite(v) ? v.toLocaleString('en-US', d === null || d === undefined ? { maximumFractionDigits: 3 } : { minimumFractionDigits: d, maximumFractionDigits: d }) : v.toLocaleString('en-US') })
const fixedUnit = (suffix: string): Formatter => (v, d) => ({ text: toFixed(v, d), suffix })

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

const UNITS: Record<string, Formatter> = {
  none: (v, d) => ({ text: toFixed(v, d) }),
  short: scaled(1000, ['', ' K', ' Mil', ' Bil', ' Tri', ' Quadr', ' Quint', ' Sext', ' Sept']),
  percent: fixedUnit('%'),
  percentunit: (v, d) => ({ text: toFixed(v * 100, d), suffix: '%' }),
  bytes: binary('B'),
  decbytes: decimalSI('B'),
  bits: binary('b'),
  decbits: decimalSI('b'),
  kbytes: (v, d) => binary('B')(v * 1024, d),
  mbytes: (v, d) => binary('B')(v * 1024 * 1024, d),
  bps: decimalSI('bps'),
  Bps: decimalSI('B/s'),
  binBps: binary('B/s'),
  binbps: binary('bps'),
  reqps: count('req/s'),
  rps: count('rd/s'),
  wps: count('wr/s'),
  iops: count('io/s'),
  ops: count('ops'),
  cps: count('c/s'),
  pps: decimalSI('p/s'),
  eps: count('evt/s'),
  locale,
  s: seconds,
  ms: (v, d) => seconds(v / 1000, d),
  'µs': (v, d) => seconds(v / 1e6, d),
  ns: (v, d) => seconds(v / 1e9, d),
  m: (v, d) => seconds(v * 60, d),
  h: (v, d) => seconds(v * 3600, d),
  d: (v, d) => seconds(v * 86400, d),
  hertz: decimalSI('Hz'),
  celsius: fixedUnit('°C'),
  // Grafana's "as it is": no unit to write
  string: (v, d) => ({ text: toFixed(v, d) }),
  gbytes: (v, d) => binary('B')(v * 1024 ** 3, d),
  tbytes: (v, d) => binary('B')(v * 1024 ** 4, d),
  deckbytes: (v, d) => decimalSI('B')(v * 1000, d),
  decmbytes: (v, d) => decimalSI('B')(v * 1000 ** 2, d),
  decgbytes: (v, d) => decimalSI('B')(v * 1000 ** 3, d),
  bool: (v) => ({ text: v === 0 ? 'False' : 'True' }),
  bool_yes_no: (v) => ({ text: v === 0 ? 'No' : 'Yes' }),
  bool_on_off: (v) => ({ text: v === 0 ? 'Off' : 'On' }),
}

/** A value written in its Grafana unit; a unit not converted here is written after the number, so it does not read as a plain one. */
export function formatValue(value: number | null | undefined, unit?: string, decimals?: number | null): Formatted {
  if (value === null || value === undefined || Number.isNaN(value)) return { text: '-' }
  const u = unit ?? ''
  if (u.startsWith('suffix:')) return { text: toFixed(value, decimals), suffix: u.slice(7) }
  if (u.startsWith('prefix:')) return { text: toFixed(value, decimals), prefix: u.slice(7) }
  if (u.startsWith('si:')) return decimalSI(u.slice(3))(value, decimals)
  if (u.startsWith('count:')) return count(u.slice(6))(value, decimals)
  if (u === '' || UNITS[u]) return (UNITS[u] ?? UNITS.none)(value, decimals)
  return { text: toFixed(value, decimals), suffix: ` ${u}` }
}
