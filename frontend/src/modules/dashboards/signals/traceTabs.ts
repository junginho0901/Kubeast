// The Traces screen's two grouped views, each one TraceQL metrics query the Explore box runs on a press: exceptions by
// type (span events named exception) and calls to other services by address (client spans). They are shown only for a
// trace store that answers TraceQL metrics (ObsSources.traces.metricsQuery).

export interface TraceTab {
  id: 'exceptions' | 'externalRate' | 'externalErrors' | 'externalP95' | 'messagingRate' | 'messagingP95'
  // the catalog key of the tab's name
  label: string
  expr: string
}

export const TRACE_TABS: readonly TraceTab[] = [
  { id: 'exceptions', label: 'dashboards.signal.tabExceptions', expr: '{ event:name = "exception" } | rate() by (event.exception.type)' },
  { id: 'externalRate', label: 'dashboards.signal.tabExternalRate', expr: '{ kind = client && span.server.address != nil } | rate() by (span.server.address)' },
  { id: 'externalErrors', label: 'dashboards.signal.tabExternalErrors', expr: '{ kind = client && status = error && span.server.address != nil } | rate() by (span.server.address)' },
  { id: 'externalP95', label: 'dashboards.signal.tabExternalP95', expr: '{ kind = client && span.server.address != nil } | quantile_over_time(duration, .95) by (span.server.address)' },
  // messaging spans (OpenTelemetry messaging.* attributes) by destination: the rate and the p95 of their durations
  { id: 'messagingRate', label: 'dashboards.signal.tabMessagingRate', expr: '{ span.messaging.destination.name != nil } | rate() by (span.messaging.destination.name)' },
  { id: 'messagingP95', label: 'dashboards.signal.tabMessagingP95', expr: '{ span.messaging.destination.name != nil } | quantile_over_time(duration, .95) by (span.messaging.destination.name)' },
]

/** The address of a tab: the Traces screen with its query and kind, which the open page runs as an address change. */
export function traceTabHref(tab: TraceTab, current: URLSearchParams): string {
  const p = new URLSearchParams()
  for (const k of ['from', 'to', 'tz', 'cluster', 'source', 'namespace']) {
    const v = current.get(k)
    if (v) p.set(k, v)
  }
  p.set('store', 'tempo')
  p.set('expr', tab.expr)
  p.set('kind', 'timeseries')
  return `/traces?${p.toString()}`
}
