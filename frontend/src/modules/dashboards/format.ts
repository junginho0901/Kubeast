// How a panel writes a value and picks its colour: Grafana's unit IDs (the model keeps them as Grafana writes them),
// its decimals rule, thresholds, value mappings, the reducers of stat, gauge and bargauge, and series names from the
// legend format. Colours are the theme tokens of index.css, never fixed colours.

import type { FieldConfig, Thresholds } from './model'
import { stringToJsRegex, testRe } from './transforms/pattern'
import { calc, isReducer } from './transforms/reducers'

// ---- colours ----

export const SERIES_TOKENS = Array.from({ length: 10 }, (_, i) => `series-${i + 1}`)

/** A theme token as CSS: var(--color-<token>). An unknown token reads as neutral. */
export function tokenColor(token: string | undefined): string {
  const known = token && (/^series-(10|[1-9])$/.test(token) || ['state-ok', 'state-warn', 'state-crit', 'state-info', 'neutral'].includes(token))
  return `var(--color-${known ? token : 'neutral'})`
}

/** Grafana's colour mode "Classic palette (by series name)": a series keeps its colour whatever its place among the series. */
export const BY_NAME_MODE = 'palette-classic-by-name'

/** The series token of the i-th series, in index.css's order. */
export function seriesToken(i: number): string {
  return SERIES_TOKENS[((i % SERIES_TOKENS.length) + SERIES_TOKENS.length) % SERIES_TOKENS.length]
}

/**
 * The series token a name always gets, whatever panel it is on and whatever place it has in that panel (FNV-1a of the name):
 * the same label value reads the same colour across panels. Two names may meet on one of the ten tokens.
 */
export function consistentToken(name: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return SERIES_TOKENS[h % SERIES_TOKENS.length]
}

const NAMED_TOKENS: Record<string, string> = {
  green: 'state-ok', red: 'state-crit', orange: 'state-warn', yellow: 'state-warn', blue: 'state-info', purple: 'series-2',
  text: 'neutral', transparent: 'neutral', white: 'neutral', black: 'neutral',
}

/**
 * A Grafana colour (a name, #rgb/#rrggbb or rgb()) as a theme token, the way dashboards-service's importer reads one
 * (internal/importer/grafana colors.go): for the colours an override or a value mapping still holds as Grafana wrote them.
 */
export function tokenOfGrafanaColor(color: string | undefined): string {
  const s = (color ?? '').trim().toLowerCase()
  if (!s) return 'neutral'
  if (/^series-(10|[1-9])$/.test(s) || ['state-ok', 'state-warn', 'state-crit', 'state-info', 'neutral'].includes(s)) return s
  let base = s
  for (const p of ['super-light-', 'light-', 'semi-dark-', 'dark-']) if (base.startsWith(p)) base = base.slice(p.length)
  if (NAMED_TOKENS[base]) return NAMED_TOKENS[base]
  const rgb = parseRGB(s)
  return rgb ? byHue(...rgb) : 'neutral'
}

function parseRGB(s: string): [number, number, number] | null {
  if (s.startsWith('#')) {
    let h = s.slice(1)
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    if (h.length !== 6 && h.length !== 8) return null
    const v = parseInt(h.slice(0, 6), 16)
    if (Number.isNaN(v)) return null
    return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]
  }
  const m = /^rgba?\(([^)]*)\)/.exec(s)
  if (!m) return null
  const parts = m[1].split(',').slice(0, 3).map((p) => parseFloat(p.trim()))
  return parts.length === 3 && parts.every((p) => Number.isFinite(p)) ? [parts[0], parts[1], parts[2]] : null
}

function byHue(r0: number, g0: number, b0: number): string {
  const [r, g, b] = [r0 / 255, g0 / 255, b0 / 255]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max - min < 0.12) return 'neutral'
  let h = max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4
  h *= 60
  if (h < 0) h += 360
  if (h < 20 || h >= 340) return 'state-crit'
  if (h < 65) return 'state-warn'
  if (h < 165) return 'state-ok'
  if (h < 260) return 'state-info'
  return 'series-2'
}

// ---- numbers (Grafana valueFormats: toFixed, getDecimalsForValue, scaledUnits) ----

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

// ---- colour schemes that run along the value ----

// Grafana's continuous schemes in three steps of the theme's colours (the theme has no gradient): [low, middle, high].
const CONTINUOUS_STEPS: Record<string, [string, string, string]> = {
  'continuous-GrYlRd': ['state-ok', 'state-warn', 'state-crit'],
  'continuous-RdYlGr': ['state-crit', 'state-warn', 'state-ok'],
  'continuous-BlYlRd': ['state-info', 'state-warn', 'state-crit'],
  'continuous-YlRd': ['state-warn', 'state-warn', 'state-crit'],
  'continuous-YlBl': ['state-warn', 'state-info', 'state-info'],
  'continuous-BlPu': ['state-info', 'series-2', 'series-2'],
}
// one colour family: its one theme colour at every position
const CONTINUOUS_SINGLE: Record<string, string> = {
  'continuous-blues': 'state-info', 'continuous-greens': 'state-ok', 'continuous-reds': 'state-crit', 'continuous-purples': 'series-2',
}

/** Whether a colour mode runs along the value (continuous-*, shades) and so colours a value by where it falls in min to max. */
export const isPositionMode = (mode: string | undefined): mode is string => !!mode && (mode.startsWith('continuous-') || mode === 'shades')

/**
 * The token of a value at `position` (0 at min, 1 at max) under a colour mode that runs along the value. Undefined where the
 * mode has no colours of its own here (shades, an unknown scheme: the series' own colour is used), or the position is not a number.
 */
export function positionToken(mode: string, position: number | null | undefined): string | undefined {
  if (position === null || position === undefined || !Number.isFinite(position)) return undefined
  const p = Math.min(1, Math.max(0, position))
  const single = CONTINUOUS_SINGLE[mode]
  if (single) return single
  const steps = CONTINUOUS_STEPS[mode]
  return steps ? steps[p < 1 / 3 ? 0 : p < 2 / 3 ? 1 : 2] : undefined
}

// ---- thresholds and mappings ----

/** The token of the threshold step a value falls in (percentage steps read against min and max). */
export function thresholdToken(value: number | null | undefined, thresholds: Thresholds | undefined, min = 0, max = 100): string | undefined {
  const steps = thresholds?.steps ?? []
  if (steps.length === 0 || value === null || value === undefined || !Number.isFinite(value)) return undefined
  const v = thresholds?.mode === 'percentage' ? (max === min ? 0 : ((value - min) / (max - min)) * 100) : value
  let token = steps[0].color
  for (const step of steps.slice(1)) {
    if (step.value === null || step.value === undefined) continue
    if (v >= step.value) token = step.color
  }
  return token
}

interface Mapped {
  text?: string
  token?: string
}

/** A value mapping (value, range, regex, special) of Grafana's shape, as the model keeps them; a text cell and a true or false are mapped too. */
export function mapValue(value: number | string | boolean | null | undefined, mappings: unknown[] | undefined): Mapped | undefined {
  for (const raw of mappings ?? []) {
    const m = raw as { type?: string; options?: Record<string, unknown> }
    const options = m.options ?? {}
    const result = (r: unknown): Mapped => {
      const o = (r ?? {}) as { text?: string; color?: string }
      return { text: o.text, token: o.color ? tokenOfGrafanaColor(o.color) : undefined }
    }
    if (m.type === 'value' && value !== null && value !== undefined) {
      const hit = options[String(value)]
      if (hit) return result((hit as { result?: unknown }).result ?? hit)
    }
    if (m.type === 'range' && typeof value === 'number') {
      const from = options.from as number | null | undefined
      const to = options.to as number | null | undefined
      if ((from === null || from === undefined || value >= from) && (to === null || to === undefined || value <= to)) return result(options.result)
    }
    if (m.type === 'regex' && value !== null && value !== undefined && typeof options.pattern === 'string') {
      // as a transformation reads a pattern: plain text matches the whole value, /…/flags any part of it, and one that is
      // neither matches nothing. The text takes the matched part's place, $1 naming a group
      const re = stringToJsRegex(options.pattern)
      if (re && testRe(re, String(value))) {
        const hit = result(options.result)
        if (hit.text === undefined) return hit
        re.lastIndex = 0
        return { ...hit, text: String(value).replace(re, hit.text) }
      }
    }
    if (m.type === 'special') {
      const match = options.match as string | undefined
      const nullish = value === null || value === undefined
      if (
        (match === 'null' && nullish) || (match === 'nan' && Number.isNaN(value)) || (match === 'null+nan' && (nullish || Number.isNaN(value))) ||
        (match === 'true' && value === true) || (match === 'false' && value === false) || (match === 'empty' && value === '')
      ) {
        return result(options.result)
      }
    }
  }
  return undefined
}

/** What a field shows for a value: its mapping's text, else the value in its unit, else the field's no-value text. */
export function displayValue(value: number | null | undefined, field: FieldConfig | undefined, noValue = '-'): { text: string; token?: string } {
  const { prefix, text, suffix, token } = displayParts(value, field, noValue)
  return { text: `${prefix}${text}${suffix}`, token }
}

/** displayValue with the unit apart: the number's text, and the prefix and suffix the unit puts around it (a stat draws them small). */
export function displayParts(value: number | null | undefined, field: FieldConfig | undefined, noValue = '-'): { prefix: string; text: string; suffix: string; token?: string } {
  const mapped = mapValue(value, field?.mappings)
  if (mapped?.text !== undefined) return { prefix: '', text: mapped.text, suffix: '', token: mapped.token }
  if (value === null || value === undefined || Number.isNaN(value)) return { prefix: '', text: field?.noValue || noValue, suffix: '', token: mapped?.token }
  const f = formatValue(value, field?.unit, field?.decimals)
  return { prefix: f.prefix ?? '', text: f.text, suffix: f.suffix ?? '', token: mapped?.token }
}

// ---- reducers (Grafana fieldReducer: the calcs of reduceOptions) ----

export const REDUCERS = ['lastNotNull', 'last', 'firstNotNull', 'first', 'mean', 'max', 'min', 'sum', 'count', 'range', 'delta', 'diff'] as const

/** Whether a calc gives a number here: every Grafana reducer id but the two that answer true or false. */
export const worksOut = (id: string): boolean => isReducer(id) && id !== 'allIsZero' && id !== 'allIsNull'

/** A series reduced by the same reducers the transformations use; null for a calc that is not worked out (never another calc's value). */
export function reduce(values: (number | null)[], id = 'lastNotNull'): number | null {
  const v = worksOut(id) ? calc(id, values) : null
  return typeof v === 'number' ? v : null
}

// ---- series names (the Prometheus data source's legend format) ----

/** A series' name: its legend with {{label}} written in, else the metric and its labels as Prometheus writes them. */
export function seriesName(labels: Record<string, string>, legend?: string): string {
  if (legend && legend !== '__auto') return legend.replace(/\{\{\s*(.+?)\s*\}\}/g, (_, name: string) => labels[name] ?? '')
  const { __name__: name = '', ...rest } = labels
  const parts = Object.entries(rest).map(([k, v]) => `${k}="${v}"`)
  if (parts.length === 0) return name || '{}'
  return `${name}{${parts.join(', ')}}`
}
