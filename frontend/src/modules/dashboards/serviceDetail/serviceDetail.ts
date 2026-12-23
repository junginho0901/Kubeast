// The side panel of the service overview dashboard: what one service spends its time on. The endpoints and database
// calls come from the span metrics the dashboard itself draws (the OpenTelemetry Collector's spanmetrics connector), the
// slow spans from one trace search. Every read is one instant query or one search with a limit.

import type { FoundTrace } from '../api'
import { quote } from '../explore/builders/tempoBuilder'

/** The tag a dashboard made from the service overview template carries. */
export const SERVICE_TEMPLATE_TAG = 'template:service-overview-otel'
export const CALLS = 'traces_span_metrics_calls_total'
const BUCKET = 'traces_span_metrics_duration_milliseconds_bucket'
export const TOP_ROWS = 10
export const SEARCH_LIMIT = 50
export const SEARCH_SPSS = 3

export const rangeSeconds = (fromMs: number, toMs: number): number => Math.max(60, Math.round((toMs - fromMs) / 1000))

const topP95 = (selector: string): string => `topk(${TOP_ROWS}, histogram_quantile(0.95, sum by (le, span_name) (${selector})))`
const rateOf = (matchers: string, seconds: number): string => `rate(${BUCKET}{${matchers}}[${seconds}s])`

/** The slowest endpoints: the service's server spans by name, by their p95. */
export function endpointQuery(service: string, seconds: number): string {
  return topP95(rateOf(`service_name=${quote(service)},span_kind="SPAN_KIND_SERVER"`, seconds))
}

/** The slowest database calls: client spans whose metrics carry a database attribute, under either of its two names. */
export function databaseQuery(service: string, seconds: number): string {
  const of = (label: string) => rateOf(`service_name=${quote(service)},span_kind="SPAN_KIND_CLIENT",${label}!=""`, seconds)
  return topP95(`${of('db_system')} or ${of('db_system_name')}`)
}

export interface Operation {
  name: string
  p95Ms: number
}

/** The rows of an answer, the slowest first; a series with no number (no requests) is left out. */
export function operations(results: readonly { metric?: Record<string, string>; value?: number | null }[]): Operation[] {
  return results
    .flatMap((r) => (typeof r.value === 'number' && Number.isFinite(r.value) ? [{ name: r.metric?.span_name ?? '', p95Ms: r.value }] : []))
    .sort((a, b) => b.p95Ms - a.p95Ms || (a.name < b.name ? -1 : 1))
    .slice(0, TOP_ROWS)
}

/** The duration a slow span is above: the middle of the listed endpoints' p95, so that some of them have slower ones; 0 without any. */
export function slowThresholdMs(endpoints: readonly Operation[]): number {
  return endpoints.length === 0 ? 0 : Math.max(1, Math.round(endpoints[Math.floor(endpoints.length / 2)].p95Ms))
}

/** `select(name)`: Tempo answers a matched span without its name unless the query asks for it. */
export function slowSpanQuery(service: string, thresholdMs: number): string {
  return `{ resource.service.name = ${quote(service)}${thresholdMs > 0 ? ` && duration > ${thresholdMs}ms` : ''} } | select(name)`
}

/** The names of the services with span metrics in the range that ends where it is asked. */
export const servicesQuery = (seconds: number): string => `group by (service_name) (present_over_time(${CALLS}[${seconds}s]))`

export interface SlowSpan {
  traceId: string
  spanId: string
  name: string
  durationMs: number
}

/** The slowest spans among those the search returned. */
export function slowSpans(traces: readonly FoundTrace[]): SlowSpan[] {
  return traces
    .flatMap((t) => t.spans.map((s) => ({ traceId: t.traceId, spanId: s.spanId, name: s.name ?? '', durationMs: s.durationMs })))
    .sort((a, b) => b.durationMs - a.durationMs || (a.spanId < b.spanId ? -1 : 1))
    .slice(0, TOP_ROWS)
}
