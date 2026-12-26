// The query inspector's four tabs, made from what the panel already read: its requests as they were sent, the answer
// (the series it holds, the transformed tables), the read's numbers and the queries. Nothing here reads a store.

import type { PanelRequest } from './queries'
import type { PanelResult } from './panels/common'
import type { Panel } from './model'
import type { TransformRun } from './transforms'
import { rowCount } from './transforms/types'

export interface RequestRow {
  // of a panel asked of several clusters: the cluster's name
  cluster?: string
  refId: string
  kind: string
  expr: string
  // seconds since 1970 (a log search's are RFC 3339 text, kept as it is)
  start?: number | string
  end?: number | string
  step?: number
  instant?: boolean
  // a request not sent: why
  skipped?: string
  // how long the read took (ms), of the read this answer comes from
  tookMs?: number
  // what the answer holds: the first and last time of its points (seconds) and the step between them (the commonest gap), as the store gave them
  answer?: AnswerSpan
}

export interface AnswerSpan {
  from: number
  to: number
  stepSec?: number
}

/** The first and last time of a query's points and the step they come at; none when the answer holds no time series. */
export function answerSpan(frames: readonly { times: number[] }[]): AnswerSpan | null {
  let from = Infinity
  let to = -Infinity
  const gaps = new Map<number, number>()
  for (const f of frames) {
    if (f.times.length === 0) continue
    from = Math.min(from, f.times[0])
    to = Math.max(to, f.times[f.times.length - 1])
    for (let i = 1; i < f.times.length; i++) {
      const g = f.times[i] - f.times[i - 1]
      if (g > 0) gaps.set(g, (gaps.get(g) ?? 0) + 1)
    }
  }
  if (from === Infinity) return null
  let step: number | undefined
  let best = 0
  for (const [g, n] of gaps) if (n > best || (n === best && step !== undefined && g < step)) { best = n; step = g }
  return { from, to, ...(step === undefined ? {} : { stepSec: step }) }
}

export interface SeriesRow {
  refId: string
  name: string
  points: number
  nulls: number
}

export interface InspectStats {
  readAt?: number
  queries: number
  sent: number
  series: number
  points: number
  // lines of a logs query and traces of a search
  lines: number
  traces: number
  moreSeries: number
  // a rough size of the answer as JSON, in bytes
  bytes: number
  // the slowest read and the reads' total time (ms), where they were timed
  slowestMs?: number
  totalMs?: number
  // rows of the tables the transformations gave, with each step's rows before and after
  transformedRows?: number
  steps: { id: string; rowsIn: number; rowsOut: number }[]
}

export interface Inspect {
  requests: RequestRow[]
  series: SeriesRow[]
  stats: InspectStats
  // the answer's series as JSON, cut at PREVIEW_CHARS
  json: string
  jsonCut: boolean
}

export const PREVIEW_CHARS = 20_000

export const INSPECT_TABS = ['request', 'response', 'stats', 'queries', 'panel'] as const

// A name is a secret's when it says so once case, underscores, hyphens and spaces are left out (API_TOKEN, x-api-key, Private Key).
const SECRET_NAME = /token|secret|passw|pwd|passphrase|jwt|apikey|authorization|credential|cookie|bearer|session|auth(?!or)|privatekey|accesskey|secretkey|signingkey|signature|sig$/
const secretName = (name: string): boolean => SECRET_NAME.test(name.toLowerCase().replace(/[\s_-]/g, ''))
const decoded = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }
// a pair of an address's query or fragment: ?a=b&c=d, #access_token=x
const ADDRESS_PAIR = /([?&#;])([^=&;#\s]+)=([^&;#\s]*)/g
// user:password@ of an address
const ADDRESS_USERINFO = /(\/\/[^/\s:@]+:)[^@/\s]+@/g
// Authorization: <scheme> <credential> and a bare Bearer or Basic credential, in any case
const AUTH_LINE = /(authorization\s*[:=]\s*)\S+(?:\s+\S+)?/gi
const SCHEME = /\b(bearer|basic)\s+[^\s"',;]+/gi
// name: value, name=value and "name": "value" in a text (a log line, a curl command, JSON that is not parsed): the value when the name is a secret's
const NAME_VALUE = /([A-Za-z_][\w.-]*)(["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;&}\])"']+)/g
const MASK = '***'
const PANEL_JSON_CHARS = 100_000
const HEADER_NAME_FIELDS = ['name', 'key', 'header']
const HEADER_VALUE_FIELDS = ['value', 'val']
// the places a `token` is a colour token of this console, not a secret: color, colors, thresholds and their steps
const COLOUR_PLACES = new Set(['color', 'colors', 'thresholds', 'steps'])

function maskedText(s: string): string {
  // a text that is JSON is read as JSON and masked by the same rules, then written as a text again
  if (/^\s*[{[]/.test(s)) {
    try { return JSON.stringify(masked(JSON.parse(s), 1, '')) } catch { /* not JSON: masked as text below */ }
  }
  return s
    .replace(ADDRESS_PAIR, (m, sep: string, name: string, _value: string) => (secretName(decoded(name)) ? `${sep}${name}=${MASK}` : m))
    .replace(ADDRESS_USERINFO, `$1${MASK}@`)
    .replace(AUTH_LINE, `$1${MASK}`)
    .replace(SCHEME, `$1 ${MASK}`)
    .replace(NAME_VALUE, (m, name: string, sep: string, value: string) => {
      if (!secretName(name)) return m
      const q = value[0] === '"' || value[0] === "'" ? value[0] : ''
      return `${name}${sep}${q}${MASK}${q}`
    })
}

// `parent` is the key the value sits under (an array passes its own on to its items)
function masked(v: unknown, depth: number, parent: string): unknown {
  if (typeof v === 'string') return maskedText(v)
  if (v === null || typeof v !== 'object') return v
  if (depth > 20) return MASK
  if (Array.isArray(v)) {
    // a header written as [name, value]: the value of a secret header
    if (v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string' && secretName(v[0])) return [v[0], MASK]
    return v.map((x) => masked(x, depth + 1, parent))
  }
  const obj = v as Record<string, unknown>
  // a header written as {name, value} (or {key, value}, {header, value}), the field names in any case: the value of a secret header
  const fieldOf = (names: string[]) => Object.keys(obj).filter((k) => names.includes(k.toLowerCase()))
  const named = fieldOf(HEADER_NAME_FIELDS).map((k) => obj[k]).find((x): x is string => typeof x === 'string')
  const valueFields = fieldOf(HEADER_VALUE_FIELDS)
  const secretPair = named !== undefined && secretName(named) && valueFields.length > 0
  const colourPlace = COLOUR_PLACES.has(parent.toLowerCase())
  return Object.fromEntries(Object.entries(obj).map(([k, x]) => {
    if (x === null) return [k, x]
    if (secretPair && valueFields.includes(k)) return [k, MASK]
    if (secretName(k) && !(colourPlace && k.toLowerCase() === 'token' && typeof x === 'string')) return [k, MASK]
    return [k, masked(x, depth + 1, k)]
  }))
}

/**
 * The panel as the dashboard keeps it, for the inspector's Panel tab: its queries, options, links and overrides, never
 * what a read answered (no series, no log line, no row) and never a secret a link or an option holds (a key named like
 * one, a token in an address's query, an Authorization value, written as ***). Cut at PANEL_JSON_CHARS.
 */
export function panelJsonOf(panel: Panel): string {
  // only what a panel definition is made of: a field a read or a screen added to the object is never written out
  const { title, description, kind, queries, fieldDefaults, overrides, transforms, options, repeat, show, ext, libraryPanel } = panel
  const own = { title, description, kind, queries, fieldDefaults, overrides, transforms, options, repeat, show, ext }
  const text = JSON.stringify(masked({ ...own, ...(libraryPanel ? { libraryPanel: { id: libraryPanel.id, name: libraryPanel.name } } : {}) }, 0, ''), null, 2)
  return text.length > PANEL_JSON_CHARS ? text.slice(0, PANEL_JSON_CHARS) : text
}
export type InspectTab = (typeof INSPECT_TABS)[number]

/** The tab a key moves to: the arrows step through the four (wrapping), Home and End go to the ends; null for any other key. */
export function nextInspectTab(tab: InspectTab, key: string): InspectTab | null {
  const i = INSPECT_TABS.indexOf(tab)
  if (key === 'ArrowRight') return INSPECT_TABS[(i + 1) % INSPECT_TABS.length]
  if (key === 'ArrowLeft') return INSPECT_TABS[(i + INSPECT_TABS.length - 1) % INSPECT_TABS.length]
  if (key === 'Home') return INSPECT_TABS[0]
  if (key === 'End') return INSPECT_TABS[INSPECT_TABS.length - 1]
  return null
}

export function inspectOf(requests: PanelRequest[], result: PanelResult | null, readAt: number | undefined, run: TransformRun | null): Inspect {
  const rows: RequestRow[] = requests.map((r) => {
    if (r.kind === 'skipped') return { refId: r.refId, kind: 'skipped', expr: '', skipped: r.reason }
    const base: RequestRow = { refId: r.refId, kind: r.kind, expr: 'expr' in r ? r.expr : '' }
    if ('start' in r) base.start = r.start
    if ('end' in r) base.end = r.end
    if ('step' in r) base.step = r.step
    if ('instant' in r) base.instant = r.instant
    const took = result?.took?.[r.refId]
    if (took !== undefined) base.tookMs = took
    const cluster = r.kind === 'prometheus' && r.clusterName !== undefined ? r : null
    if (cluster) base.cluster = cluster.clusterName
    const span = answerSpan((result?.frames ?? []).filter((f) => f.refId === r.refId && (!cluster || f.of?.id === cluster.cluster)))
    if (span) base.answer = span
    return base
  })
  const timed = rows.flatMap((r) => (r.tookMs === undefined ? [] : [r.tookMs]))
  const frames = result?.frames ?? []
  const series = frames.map((f) => ({ refId: f.refId, name: f.name, points: f.values.length, nulls: f.values.filter((v) => v === null).length }))
  const plain = JSON.stringify(frames.map((f) => ({ refId: f.refId, name: f.name, labels: f.labels, times: f.times, values: f.values })))
  const jsonFull = JSON.stringify(frames.map((f) => ({ refId: f.refId, name: f.name, labels: f.labels, times: f.times.slice(0, 50), values: f.values.slice(0, 50) })), null, 1)
  return {
    requests: rows,
    series,
    stats: {
      ...(readAt === undefined ? {} : { readAt }),
      queries: requests.length,
      sent: requests.filter((r) => r.kind !== 'skipped').length,
      series: frames.length,
      points: frames.reduce((n, f) => n + f.values.length, 0),
      lines: result?.logs.length ?? 0,
      traces: result?.traces?.length ?? 0,
      moreSeries: result?.moreSeries ?? 0,
      bytes: plain.length,
      ...(timed.length > 0 ? { slowestMs: Math.max(...timed), totalMs: timed.reduce((a, b) => a + b, 0) } : {}),
      ...(run && run.ran.length > 0 ? { transformedRows: run.tables.reduce((n, t) => n + rowCount(t), 0) } : {}),
      steps: (run?.steps ?? []).map((s) => ({ id: s.id, rowsIn: s.rowsIn, rowsOut: s.rowsOut })),
    },
    json: jsonFull.slice(0, PREVIEW_CHARS),
    jsonCut: jsonFull.length > PREVIEW_CHARS || frames.some((f) => f.values.length > 50),
  }
}
