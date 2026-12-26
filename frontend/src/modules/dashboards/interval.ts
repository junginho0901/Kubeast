// The interval of a panel's query, worked out the way Grafana 13.3.0 does it: the interval the screen asks for
// (screenInterval), and the step, built-in variables and aligned range the Prometheus data source makes of it
// (promStep, promInterpolate, promRange). A port of dashboards-service's internal/interval, held to the same answers
// Grafana gave (interval.test.ts reads that package's testdata).
//
// Durations are nanoseconds as bigint, so a step and a range behave as Go's time.Duration does there.

const NS = 1n
const US = 1_000n * NS
const MS = 1_000n * US
const SEC = 1_000n * MS
const MIN = 60n * SEC
const HOUR = 60n * MIN

// ---- the screen's interval (@grafana/data rangeutil.calculateInterval) ----

const SCREEN_UNITS: Record<string, number> = { y: 31536000, M: 2592000, w: 604800, d: 86400, h: 3600, m: 60, s: 1, ms: 0.001 }
const SCREEN_NUMBER = /^\s*[-+]?\d+(\.\d*)?\s*$/
const SCREEN_UNIT = /^(-?\d+(?:\.\d+)?)(ms|[Mwdhmsy])/

const SCREEN_STEPS: [number, number][] = [
  [10, 1], [15, 10], [35, 20], [75, 50], [150, 100], [350, 200], [750, 500], [1500, 1000], [3500, 2000],
  [7500, 5000], [12500, 10000], [17500, 15000], [25000, 20000], [45000, 30000], [90000, 60000],
  [210000, 120000], [450000, 300000], [750000, 600000], [1050000, 900000], [1500000, 1200000],
  [2700000, 1800000], [5400000, 3600000], [9000000, 7200000], [16200000, 10800000], [32400000, 21600000],
  [86400000, 43200000], [604800000, 86400000], [1814400000, 604800000], [3628800000, 2592000000],
]

function screenMs(s: string): number {
  if (SCREEN_NUMBER.test(s)) {
    const n = parseFloat(s.trim())
    if (n !== 0) return 1000 * Math.trunc(n)
  }
  const m = SCREEN_UNIT.exec(s)
  if (!m) throw new Error(`invalid interval "${s}": a number with a unit (ms, s, m, h, d, w, M, y) or a bare number of seconds`)
  const count = parseInt(m[1].split('.')[0], 10)
  return SCREEN_UNITS[m[2]] * 1000 * count
}

function screenRound(ms: number): number {
  for (const [below, to] of SCREEN_STEPS) if (ms < below) return to
  return 31536000000
}

/** Whether text is a step screenInterval can give at some range, or the minimum `low` written as it gives it. */
export function isScreenStep(text: string, low = ''): boolean {
  const written = (ms: number) => secondsToHms(ms / 1000)
  return SCREEN_STEPS.some(([, to]) => written(to) === text) || written(31536000000) === text || (low !== '' && written(screenMs(low)) === text)
}

function secondsToHms(seconds: number): string {
  const inYear = seconds % 31536000
  const inDay = inYear % 86400
  const inHour = inDay % 3600
  const units: [number, string][] = [
    [Math.floor(seconds / 31536000), 'y'],
    [Math.floor(inYear / 86400), 'd'],
    [Math.floor(inDay / 3600), 'h'],
    [Math.floor(inHour / 60), 'm'],
    [Math.floor(inHour % 60), 's'],
    [Math.floor(seconds * 1000), 'ms'],
  ]
  for (const [n, name] of units) if (n !== 0) return `${n}${name}`
  return 'less than a millisecond'
}

/** The interval a panel's query asks for: the range over the points it draws, rounded, at least lowLimit. */
export function screenInterval(rangeMs: number, maxDataPoints: number, lowLimit = ''): { intervalMs: number; interval: string } {
  const low = lowLimit !== '' ? screenMs(lowLimit) : 1
  let ms = screenRound(rangeMs / maxDataPoints)
  if (low > ms) ms = low
  return { intervalMs: Math.trunc(ms), interval: secondsToHms(ms / 1000) }
}

// ---- the Prometheus data source (promlib CalculatePrometheusInterval, InterpolateVariables, AlignTimeRange) ----

export interface PromQuery {
  fromMs: number
  toMs: number
  // the points the panel draws: its width, or its max data points
  maxDataPoints: number
  // what the screen asked for (screenInterval)
  intervalMs: number
  // the query's min step: a duration, a bare number of seconds, <10m>, or a variable such as $__rate_interval
  minStep?: string
  intervalFactor?: number
  // the data source's scrape interval; '' is 15s
  scrapeInterval?: string
  // the dashboard's offset, which start and end are aligned in
  utcOffsetSec?: number
}

const SAFE_RESOLUTION = 11000n
const DEFAULT_RESOLUTION = 1500
const DEFAULT_MIN_STEP = 15n * SEC

const ROUND_STEPS: [bigint, bigint, boolean][] = ([
  [10, 1, true], [15, 10, true], [35, 20, true], [75, 50, true], [150, 100, true], [350, 200, true],
  [750, 500, true], [1500, 1000, true], [3500, 2000, true], [7500, 5000, true], [12500, 10000, true],
  [17500, 15000, true], [25000, 20000, true], [45000, 30000, true], [90000, 60000, true],
  [210000, 120000, true], [450000, 300000, true], [750000, 600000, true], [1050000, 900000, true],
  [1500000, 1200000, true], [2700000, 1800000, true], [5400000, 3600000, true], [9000000, 7200000, true],
  [16200000, 10800000, true], [32400000, 21600000, true], [86400000, 43200000, true],
  [172800000, 86400000, true], [604800000, 86400000, true], [1814400000, 604800000, true],
  [63072000000, 2592000000, false],
] as [number, number, boolean][]).map(([upTo, to, inclusive]) => [BigInt(upTo) * MS, BigInt(to) * MS, inclusive])

/** The first step of the rounded table that is at least `d` (`d` itself past the table's end): a step that is never below `d`, from a few values. */
export function roundStepUp(d: bigint): bigint {
  for (const [, to] of ROUND_STEPS) if (to >= d) return to
  return d
}

// The steps a stat's floor is taken up to, in seconds: each at most 1.5 times the one before, so a few pixels of width
// give the same step (and the same request) and the step is never far above what the width asks for.
const FLOOR_STEPS_SEC = [
  10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 450, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10800, 14400, 21600,
  32400, 43200, 64800, 86400, 129600, 172800, 259200, 345600, 518400, 604800, 907200, 1209600, 1814400, 2592000, 3888000, 5184000, 7776000,
].map((s) => BigInt(s) * SEC)

/** The first step of the floor ladder that is at least `d`; `d` itself where none is within 1.5 times `d` (below 7 s, past the ladder). */
export function stepFloor(d: bigint): bigint {
  for (const s of FLOOR_STEPS_SEC) if (s >= d) return s * 2n <= d * 3n ? s : d
  return d
}

/** The smallest step of a stat's range read: the range over its box's width (never more points than it asks for); 0 before the width is measured. */
export function statStepFloor(rangeMs: number, maxDataPoints: number, widthPx: number): bigint {
  if (!(widthPx > 0)) return 0n
  const points = Math.min(maxDataPoints, Math.max(1, Math.round(widthPx)))
  return stepFloor(BigInt(Math.max(1, Math.ceil(rangeMs / Math.max(1, points - 1) / 1000))) * SEC)
}

function round(d: bigint): bigint {
  for (const [upTo, to, inclusive] of ROUND_STEPS) if ((inclusive && d <= upTo) || (!inclusive && d < upTo)) return to
  return 31536000000n * MS
}

const isRate = (s: string) => ['$__rate_interval', '${__rate_interval}', '$__rate_interval_ms', '${__rate_interval_ms}'].includes(s)
const isVariable = (s: string) => ['$__interval', '${__interval}', '$__interval_ms', '${__interval_ms}'].includes(s) || isRate(s)

const GO_UNITS: Record<string, bigint> = { ns: NS, us: US, 'µs': US, 'μs': US, ms: MS, s: SEC, m: MIN, h: HOUR }
const MAX_INT64 = (1n << 63n) - 1n

/** Go's time.ParseDuration. */
export function goParseDuration(orig: string): bigint {
  const bad = () => new Error(`time: invalid duration "${orig}"`)
  let s = orig
  let neg = false
  if (s !== '' && (s[0] === '-' || s[0] === '+')) {
    neg = s[0] === '-'
    s = s.slice(1)
  }
  if (s === '0') return 0n
  if (s === '') throw bad()
  let d = 0n
  const digit = (c: string) => c >= '0' && c <= '9'
  while (s !== '') {
    if (!(s[0] === '.' || digit(s[0]))) throw bad()
    let i = 0
    let v = 0n
    while (i < s.length && digit(s[i])) {
      v = v * 10n + BigInt(s.charCodeAt(i) - 48)
      if (v > MAX_INT64) throw bad()
      i++
    }
    const pre = i > 0
    s = s.slice(i)
    let f = 0
    let scale = 1
    let post = false
    if (s !== '' && s[0] === '.') {
      s = s.slice(1)
      let j = 0
      let overflow = false
      while (j < s.length && digit(s[j])) {
        if (!overflow) {
          if (f > (Number(MAX_INT64) - 1) / 10) overflow = true
          else {
            f = f * 10 + (s.charCodeAt(j) - 48)
            scale *= 10
          }
        }
        j++
      }
      post = j > 0
      s = s.slice(j)
    }
    if (!pre && !post) throw bad()
    let k = 0
    while (k < s.length && !(s[k] === '.' || digit(s[k]))) k++
    if (k === 0) throw new Error(`time: missing unit in duration "${orig}"`)
    const u = s.slice(0, k)
    s = s.slice(k)
    const unit = GO_UNITS[u]
    if (unit === undefined) throw new Error(`time: unknown unit "${u}" in duration "${orig}"`)
    if (v > (1n << 63n) / unit) throw bad()
    v *= unit
    if (f > 0) {
      v += BigInt(Math.trunc(f * (Number(unit) / scale)))
      if (v > 1n << 63n) throw bad()
    }
    d += v
    if (d > 1n << 63n) throw bad()
  }
  if (neg) return -d
  if (d > MAX_INT64) throw bad()
  return d
}

const DATE_UNIT = /^(\d+)([dwMy])$/
const DAY = 24n * HOUR
const YEAR = BigInt(Number(DAY) * 365.25)
const DATE_UNITS: Record<string, bigint> = { d: DAY, w: 7n * DAY, M: BigInt(Number(YEAR) / 12), y: YEAR }

function parseDuration(s: string): bigint {
  const m = DATE_UNIT.exec(s)
  if (!m) return goParseDuration(s)
  return BigInt(parseInt(m[1], 10)) * DATE_UNITS[m[2]]
}

/** gtime.ParseIntervalStringToTimeDuration: <10m> as 10m, a bare number as seconds, else a duration with d, w, M, y. */
export function parseInterval(raw: string): bigint {
  if (raw === '') throw new Error('invalid interval')
  let s = raw.startsWith('<') ? raw.slice(1) : raw
  if (s.endsWith('>')) s = s.slice(0, -1)
  if (/^\d+$/.test(s)) return BigInt(s) * SEC
  return parseDuration(s)
}

function minInterval(scrape: string, minStep: string, intervalMs: number): bigint {
  let step = minStep === '0s' ? '' : minStep
  if (step === '' && intervalMs !== 0) return BigInt(intervalMs) * MS
  if (step === '') step = scrape
  if (step === '') return DEFAULT_MIN_STEP
  return parseInterval(step)
}

function rateInterval(step: bigint, scrape: string): bigint {
  let d: bigint
  try {
    d = parseInterval(scrape || '15s')
  } catch {
    return 0n
  }
  const r = step + d
  return r > 4n * d ? r : 4n * d
}

/** The step the data source sends, in nanoseconds; throws on a min step that is no interval, as Grafana refuses it. */
export function promStep(q: PromQuery): bigint {
  const requested = q.minStep ?? ''
  const minStep = isVariable(requested) ? '' : requested
  const scrape = q.scrapeInterval ?? ''
  const low = minInterval(scrape, minStep, q.intervalMs)
  const span = BigInt(q.toMs) * MS - BigInt(q.fromMs) * MS
  const resolution = BigInt(q.maxDataPoints || DEFAULT_RESOLUTION)
  let step = span / resolution
  if (step < low) step = low
  else step = round(step)
  const safe = round(span / SAFE_RESOLUTION)
  if (safe > step) step = safe
  if (isRate(requested)) return rateInterval(step, scrape)
  return step * BigInt(q.intervalFactor || 1)
}

/** gtime.FormatInterval: the largest whole unit only (a year of 365 days). */
export function formatInterval(d: bigint): string {
  for (const [unit, name] of [[365n * DAY, 'y'], [DAY, 'd'], [HOUR, 'h'], [MIN, 'm'], [SEC, 's'], [MS, 'ms']] as [bigint, string][]) {
    if (d >= unit) return `${d / unit}${name}`
  }
  return '1ms'
}

/**
 * A step as a duration that is exactly the step: the largest unit that divides it (90 s is "90s", not the "1m" of
 * formatInterval), so a window written from $__interval covers every step.
 */
export function exactInterval(d: bigint): string {
  for (const [unit, name] of [[365n * DAY, 'y'], [DAY, 'd'], [HOUR, 'h'], [MIN, 'm'], [SEC, 's'], [MS, 'ms']] as [bigint, string][]) {
    if (d >= unit && d % unit === 0n) return `${d / unit}${name}`
  }
  return formatInterval(d)
}

/** Go's time.Duration.String. */
export function goDurationString(d: bigint): string {
  const neg = d < 0n
  const u = neg ? -d : d
  const frac = (value: bigint, prec: number): [string, bigint] => {
    let v = value
    let out = ''
    let print = false
    for (let i = 0; i < prec; i++) {
      const digit = v % 10n
      print = print || digit !== 0n
      if (print) out = digit.toString() + out
      v /= 10n
    }
    return [print ? `.${out}` : '', v]
  }
  let out: string
  if (u < SEC) {
    if (u === 0n) return '0s'
    const [prec, unit] = u < US ? [0, 'ns'] : u < MS ? [3, 'µs'] : [6, 'ms']
    const [f, v] = frac(u, prec)
    out = `${v}${f}${unit}`
  } else {
    const [f, whole] = frac(u, 9)
    let v = whole
    out = `${v % 60n}${f}s`
    v /= 60n
    if (v > 0n) {
      out = `${v % 60n}m${out}`
      v /= 60n
      if (v > 0n) out = `${v}h${out}`
    }
  }
  return neg ? `-${out}` : out
}

/** The built-in interval and range variables written into expr as the data source writes them. */
export function promInterpolate(q: PromQuery, expr: string, step: bigint, write: (step: bigint) => string = formatInterval): string {
  const rangeMs = q.toMs - q.fromMs
  const rangeS = Math.round(rangeMs / 1000)
  let rate: bigint
  let requested = q.minStep ?? ''
  if (requested === '$__rate_interval' || requested === '${__rate_interval}') rate = step
  else {
    if (requested === '$__interval' || requested === '${__interval}') requested = goDurationString(step)
    if (requested === '') requested = q.scrapeInterval ?? ''
    rate = rateInterval(BigInt(q.intervalMs) * MS, requested)
  }
  const replacements: [string, string][] = [
    ['__interval_ms', String(step / MS)],
    ['__interval', write(step)],
    ['__range_ms', String(rangeMs)],
    ['__range_s', String(rangeS)],
    ['__range', `${rangeS}s`],
    ['__rate_interval_ms', String(rate / MS)],
    ['__rate_interval', goDurationString(rate)],
  ]
  let out = expr
  for (const [name, value] of replacements) out = out.split(`$${name}`).join(value).split(`\${${name}}`).join(value)
  return out
}

/** Start and end, each rounded down to a multiple of the step in the dashboard's offset, as nanoseconds. */
export function promRange(q: PromQuery, step: bigint): { start: bigint; end: bigint } {
  const offset = Number(BigInt(q.utcOffsetSec ?? 0) * SEC)
  const s = Number(step)
  const align = (ms: number) => BigInt(Math.trunc(Math.floor((ms * 1e6 + offset) / s) * s - offset))
  return { start: align(q.fromMs), end: align(q.toMs) }
}

/** A duration or a time in nanoseconds as seconds, written as Go's strconv.FormatFloat(…, 'f', -1, 64) writes them. */
export function nsToSecondsText(ns: bigint): string {
  const sec = ns / SEC
  const rest = ns % SEC
  return String(Number(sec) + Number(rest) / 1e9)
}
