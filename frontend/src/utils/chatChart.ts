import { MASKED_PLACEHOLDER, PANEL_STORE, exploreLinksOf } from '@/utils/exploreLinks'
import { toolNameNow } from '@/utils/savedToolNames'

// A graph the AI asked to show under its answer (metrics_query or a logs_query metric query with chart=true,
// ai-service app/services/ai/charts.py; `promql` holds the query either way):
// the data, the query a module may keep, and the scale, tick and value helpers the chat's ChatChart draws with.

export interface ChatChartSeries {
  label: string
  // the name a dashboard panel gives the series, which its colour is chosen by (answers saved before this have none)
  panel_name?: string
  points: [number, number][] // [unix seconds, value]
}

export interface ChatChartData {
  title: string
  unit: '' | 'bytes' | 'percent' | 'cores' | 'seconds' | 'count' | 'rate'
  promql: string
  start?: string
  end?: string
  step_seconds?: number
  common_labels?: Record<string, string>
  series: ChatChartSeries[]
  hidden_series?: number
  truncated?: boolean
}

// The charts of a message's tool calls, in call order; anything not shaped like one is skipped, and a chart the AI
// redid under the same title replaces the earlier one.
export function chartsOf(toolCalls: unknown[] | undefined): ChatChartData[] {
  return chartCallsOf(toolCalls).map((c) => c.chart)
}

// The same charts, each with the tool call it came with.
export function chartCallsOf(toolCalls: unknown[] | undefined): { chart: ChatChartData; call: object }[] {
  const charts = (toolCalls ?? [])
    .filter((tc): tc is object => !!tc && typeof tc === 'object')
    .map((call) => ({ call, chart: (call as { chart?: unknown }).chart }))
    .filter((c): c is { call: object; chart: ChatChartData } => {
      const s = (c.chart as ChatChartData | undefined)?.series
      return Array.isArray(s) && s.some((x) => Array.isArray(x?.points) && x.points.length > 0)
    })
  return charts.filter((c, i) => !charts.slice(i + 1).some((later) => later.chart.title === c.chart.title))
}

// The query behind a graph, which a module may keep (the dashboards module saves it as a panel): only a graph of a
// metrics_query call, whose chart names the query the call sent and the window it ran over, so what is kept is the
// query and its window, never the points drawn. The window is written as a dashboard writes its time range: `now-<span>`
// to `now` for a call that ran back from now (since, or since_time as a span), the times it ran over for a call that
// named a time (until_time, or since_time as an RFC 3339 time).
export interface ChatChartQuery {
  store: 'prometheus' | 'loki' | 'victorialogs' | 'tempo'
  expr: string
  title: string
  unit: ChatChartData['unit']
  range: { from: string; to: string }
  // the cluster the query ran on, as the call's tool result names it (`access.cluster`); left out when it names none
  cluster?: string
  // what a read that is no graph is drawn as (callQueryOf): table, logs or traces; a graph's query leaves it out (a timeseries)
  kind?: 'table' | 'logs' | 'traces' | 'timeseries'
  // the one namespace a log or trace read named; left out when it named none
  namespace?: string
}

// since_time as a span back from now, as tool-server reads it (fromDurationRe)
const SINCE_SPAN = /^[0-9]+(m|h|d)$/

export function chartQueryOf(call: unknown): ChatChartQuery | null {
  if (!call || typeof call !== 'object') return null
  const { function: called, args, chart, access } = call as { function?: unknown; args?: unknown; chart?: Partial<ChatChartData>; access?: { cluster?: unknown } }
  const tool = toolNameNow(called)
  if (!chart || typeof chart !== 'object') return null
  // a log metric query or a trace metrics query: the call's own Explore link names the store and the window
  if (tool === 'logs_query' || tool === 'traces_metrics') {
    const q = callQueryOf(call)
    return q && q.kind === 'timeseries' && typeof chart.promql === 'string' && chart.promql.trim() === q.expr ? q : null
  }
  if (tool !== 'metrics_query') return null
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const expr = typeof chart.promql === 'string' ? chart.promql.trim() : ''
  if (!expr || MASKED_PLACEHOLDER.test(expr) || typeof given.promql !== 'string' || given.promql.trim() !== expr) return null
  const from = typeof chart.start === 'string' ? chart.start : ''
  const to = typeof chart.end === 'string' ? chart.end : ''
  const fromMs = Date.parse(from)
  const toMs = Date.parse(to)
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return null
  const sinceTime = String(given.since_time ?? '').trim()
  const untilTime = String(given.until_time ?? '').trim()
  const fixed = untilTime !== '' || (sinceTime !== '' && !SINCE_SPAN.test(sinceTime))
  const cluster = access && typeof access === 'object' && typeof access.cluster === 'string' ? access.cluster.trim() : ''
  return {
    store: 'prometheus',
    expr,
    title: typeof chart.title === 'string' ? chart.title : '',
    unit: chart.unit ?? '',
    range: fixed ? { from, to } : { from: `now-${span((toMs - fromMs) / 1000)}`, to: 'now' },
    ...(cluster ? { cluster } : {}),
  }
}

const READ_TOOLS = new Set(['metrics_query', 'logs_query', 'traces_search', 'traces_metrics', 'traces_compare', 'traces_get'])
const STORES = new Set(['prometheus', 'loki', 'victorialogs', 'tempo'])

// What a metrics read asks for: a series (range, chart or a fixed window), else one value at the call (metrics_query).
function asksForRange(args: Record<string, unknown>): boolean {
  const on = (v: unknown) => ['true', '1'].includes(String(v ?? '').trim().toLowerCase())
  return on(args.range) || on(args.chart) || String(args.since_time ?? '').trim() !== '' || String(args.until_time ?? '').trim() !== ''
}

// The saved result of a call as an object, or null: the tool's own answer (what its filters let through), never a second read.
export function resultOf(call: unknown): Record<string, unknown> | null {
  const raw = (call as { result?: unknown } | null | undefined)?.result
  if (typeof raw !== 'string') return null
  try {
    const data = JSON.parse(raw)
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null
  } catch {
    return null
  }
}

// The query of any read the AI made of a store (a table of values, log lines, a trace search or a graph), as the call's
// own Explore link names it: the server made the link from the call's query, window, cluster and store and checked who
// may open it, and the model wrote none of it. A call without such a link, or whose window is not plain, has none.
export function callQueryOf(call: unknown): ChatChartQuery | null {
  if (!call || typeof call !== 'object') return null
  const { function: called, args, chart } = call as { function?: unknown; args?: unknown; chart?: Partial<ChatChartData> }
  const tool = toolNameNow(called)
  if (typeof tool !== 'string' || !READ_TOOLS.has(tool)) return null
  const link = exploreLinksOf(call).find((l) => l.store !== PANEL_STORE && STORES.has(l.store))
  if (!link) return null
  let url: URL
  try {
    url = new URL(link.path, 'https://console.invalid')
  } catch {
    return null
  }
  const fromMs = Number(url.searchParams.get('from'))
  const toMs = Number(url.searchParams.get('to'))
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs <= 0 || toMs <= fromMs) return null
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  let kind: NonNullable<ChatChartQuery['kind']>
  if (tool === 'metrics_query') kind = asksForRange(given) ? 'timeseries' : 'table'
  else if (tool === 'logs_query') kind = chart || resultOf(call)?.kind === 'metric' ? 'timeseries' : 'logs'
  else if (tool === 'traces_metrics') kind = 'timeseries'
  else if (tool === 'traces_get') kind = 'traces'
  else kind = 'table'
  const sinceTime = String(given.since_time ?? '').trim()
  const untilTime = String(given.until_time ?? '').trim()
  const fixed = untilTime !== '' || (sinceTime !== '' && !SINCE_SPAN.test(sinceTime))
  const title = typeof chart?.title === 'string' ? chart.title : ''
  const unit = chart?.unit ?? ''
  return {
    store: link.store as ChatChartQuery['store'],
    expr: link.query,
    title,
    unit,
    kind,
    range: fixed ? { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() } : { from: `now-${span((toMs - fromMs) / 1000)}`, to: 'now' },
    cluster: link.cluster,
    ...(link.namespace ? { namespace: link.namespace } : {}),
  }
}

// A span in the largest whole unit a time range writes: 6h, 90m, 2d.
function span(seconds: number): string {
  const s = Math.max(1, Math.round(seconds))
  for (const [unit, n] of [['d', 86_400], ['h', 3_600], ['m', 60]] as const) if (s % n === 0) return `${s / n}${unit}`
  return `${s}s`
}

// Series colours: distinct on the dark chat bubbles, in this order. The tokens of index.css, whose values these were.
export const SERIES_COLORS = Array.from({ length: 10 }, (_, i) => `var(--color-series-${i + 1})`)

/** The name a series is coloured by: the name a panel gives it (`up{instance="a", job="api"}`, ai-service charts.py `panel_name`), else its label (an answer saved before). */
export const colourNameOf = (s: ChatChartSeries): string => s.panel_name ?? s.label

/**
 * The colour of each series by its name, as the dashboards' "by series name" colouring gives it (FNV-1a of the name onto the
 * ten series tokens, dashboards/format.ts `consistentToken`, held equal by chatChart.test.ts): the same series has the same
 * colour in a chat answer and on a panel that colours by series name and has no legend format of its own. As on a panel, two
 * names may meet on one colour: a colour never depends on the other series of the chart.
 */
export function seriesColorsByName(names: readonly string[]): string[] {
  return names.map((name) => {
    let h = 0x811c9dc5
    for (let i = 0; i < name.length; i++) {
      h ^= name.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    return SERIES_COLORS[h % SERIES_COLORS.length]
  })
}

export function extent(series: ChatChartSeries[]): { t0: number; t1: number; v0: number; v1: number } {
  let t0 = Infinity, t1 = -Infinity, v0 = Infinity, v1 = -Infinity
  for (const s of series) {
    for (const [t, v] of s.points) {
      if (!Number.isFinite(t) || !Number.isFinite(v)) continue
      t0 = Math.min(t0, t); t1 = Math.max(t1, t)
      v0 = Math.min(v0, v); v1 = Math.max(v1, v)
    }
  }
  if (!Number.isFinite(t0)) return { t0: 0, t1: 1, v0: 0, v1: 1 }
  if (t1 === t0) t1 = t0 + 1
  // The value axis starts at zero unless every value is below it; a flat line gets room above.
  v0 = Math.min(0, v0)
  if (v1 <= v0) v1 = v0 + 1
  return { t0, t1, v0, v1 }
}

// About `count` round ticks covering [min, max] (1, 2, 2.5 or 5 times a power of ten apart).
export function niceTicks(min: number, max: number, count = 4): number[] {
  const span = max - min
  if (!(span > 0)) return [min]
  const raw = span / Math.max(1, count)
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag
  const out: number[] = []
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toFixed(10)))
  return out
}

const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']

function short(v: number): string {
  const a = Math.abs(v)
  if (a >= 100) return v.toFixed(0)
  if (a >= 10) return v.toFixed(1).replace(/\.0$/, '')
  return v.toFixed(2).replace(/\.?0+$/, '')
}

export function formatValue(v: number, unit: ChatChartData['unit']): string {
  if (!Number.isFinite(v)) return '-'
  switch (unit) {
    case 'bytes': {
      let i = 0
      let x = v
      while (Math.abs(x) >= 1024 && i < BYTE_UNITS.length - 1) { x /= 1024; i++ }
      return `${short(x)} ${BYTE_UNITS[i]}`
    }
    case 'percent':
      return `${short(v)}%`
    case 'cores':
      return Math.abs(v) < 1 && v !== 0 ? `${short(v * 1000)}m` : short(v)
    case 'seconds':
      return Math.abs(v) < 1 && v !== 0 ? `${short(v * 1000)} ms` : `${short(v)} s`
    case 'rate':
      return `${short(v)}/s`
    default: {
      const a = Math.abs(v)
      if (a >= 1e9) return `${short(v / 1e9)}G`
      if (a >= 1e6) return `${short(v / 1e6)}M`
      if (a >= 1e3) return `${short(v / 1e3)}k`
      return short(v)
    }
  }
}

// A time tick in the viewer's zone: HH:mm within a day, MM-DD HH:mm across days.
export function formatTimeTick(t: number, spanSeconds: number): string {
  const d = new Date(t * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`
  return spanSeconds > 86400 ? `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}` : hm
}

// The point of a series nearest to time t (points are in time order).
export function nearest(points: [number, number][], t: number): [number, number] | null {
  if (points.length === 0) return null
  let lo = 0, hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid][0] <= t) lo = mid
    else hi = mid
  }
  return Math.abs(points[lo][0] - t) <= Math.abs(points[hi][0] - t) ? points[lo] : points[hi]
}
