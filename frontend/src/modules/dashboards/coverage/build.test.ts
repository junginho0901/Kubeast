import { describe, expect, it } from 'vitest'

import { buildCoverage, sortRows } from './build'
import { SIGNALS, type PanelFacts, RuleFacts, SignalColumns, Workload } from './model'

const all: SignalColumns = { requests: true, errors: true, latency: true, saturation: true, logs: true, dependencies: true }
const web: Workload = { namespace: 'shop', name: 'web' }
const api: Workload = { namespace: 'shop', name: 'api' }
const panel = (panel: string, kind: string, store: string, expr: string): PanelFacts => ({ dashboardId: 'd1', dashboardTitle: 'Shop', panel, title: panel, kind, queries: [{ store, expr }] })
const panels: PanelFacts[] = [
  panel('rps', 'timeseries', 'prometheus', 'sum(rate(http_requests_total{namespace="shop", app="web"}[5m]))'),
  panel('lat', 'timeseries', 'prometheus', 'histogram_quantile(0.9, sum by (le) (rate(http_request_duration_seconds_bucket{namespace="shop", app="web"}[5m])))'),
  panel('log', 'logs', 'loki', '{namespace="shop", app="web"}'),
]
const rules: RuleFacts[] = [
  { name: 'WebErrors', query: 'sum(rate(http_requests_total{namespace="shop", app="web", code=~"5.."}[5m])) > 1', labels: {} },
  { name: 'AnyCrash', query: 'increase(kube_pod_container_status_restarts_total[10m]) > 3', labels: {} },
  { name: 'ApiOnly', query: 'sum by (pod) (container_memory_working_set_bytes) > 1', labels: { namespace: 'shop', deployment: 'api' } },
]

describe('the table of workloads and signals', () => {
  const rows = buildCoverage({ workloads: [web, api], panels, rules, rulesRead: true, columns: all })
  const of = (w: Workload) => rows.find((r) => r.workload === w)!

  it('marks what a panel or a rule looks at, and the rest as gaps', () => {
    const c = of(web).cells
    expect(c.requests.panels.map((p) => p.panel)).toEqual(['rps'])
    expect(c.latency.panels.map((p) => p.panel)).toEqual(['lat'])
    expect(c.logs.panels.map((p) => p.panel)).toEqual(['log'])
    expect(c.errors.rules.map((r) => r.name)).toEqual(['WebErrors'])
    expect(c.saturation.state).toBe('gap')
    expect(c.dependencies.state).toBe('gap')
    expect(of(web).gaps).toBe(2)
  })

  it('counts a rule that groups by pod for the workload its own labels name, and not a bare counter for any', () => {
    expect(of(web).cells.errors.rules.map((r) => r.name)).toEqual(['WebErrors'])
    expect(of(api).cells.saturation.rules.map((r) => r.name)).toEqual(['ApiOnly'])
    expect(of(web).cells.saturation.rules).toEqual([])
  })

  it('leaves latency a gap when only the requests are counted with a duration histogram', () => {
    const count = panel('n', 'timeseries', 'prometheus', 'sum(rate(http_server_request_duration_seconds_count{namespace="shop", app="web"}[5m]))')
    const c = buildCoverage({ workloads: [web], panels: [count], rules: [], rulesRead: true, columns: all })[0].cells
    expect(c.requests.panels.map((p) => p.panel)).toEqual(['n'])
    expect(c.latency.state).toBe('gap')
  })

  it('shows a workload nothing looks at as six gaps, first', () => {
    const other = { namespace: 'shop', name: 'cart' }
    const sorted = sortRows(buildCoverage({ workloads: [web, other], panels, rules: [], rulesRead: true, columns: all }))
    expect(sorted[0].workload).toBe(other)
    expect(sorted[0].gaps).toBe(6)
  })

  it('calls a cell no panel draws unknown when the rules were not read, but a log cell a gap', () => {
    const r = buildCoverage({ workloads: [web], panels: [], rules: [], rulesRead: false, columns: all })[0]
    expect(r.cells.requests.state).toBe('unknown')
    expect(r.cells.logs.state).toBe('gap')
    expect(r.gaps).toBe(1)
  })

  it('does not call a workload covered by a node metric or by a grouping alone', () => {
    const ps = [
      panel('node', 'timeseries', 'prometheus', 'node_memory_MemAvailable_bytes'),
      panel('idle', 'timeseries', 'prometheus', 'rate(node_cpu_seconds_total{mode="idle"}[5m])'),
      panel('rps', 'timeseries', 'prometheus', 'sum by (service) (rate(http_requests_total[5m]))'),
    ]
    const batch: Workload = { namespace: 'shop', name: 'batch' }
    const r = buildCoverage({ workloads: [batch], panels: ps, rules: [], rulesRead: true, columns: all })[0]
    expect(r.cells.saturation.state).toBe('gap')
    expect(r.cells.saturation.panels).toEqual([])
    expect(r.cells.requests.state).toBe('grouped')
    expect(r.cells.requests.panels.map((p) => [p.panel, p.via])).toEqual([['rps', 'grouped']])
    expect(r.gaps).toBe(6)
  })

  it('calls a cell covered once a named or variable panel joins the grouped one', () => {
    const ps = [panel('rps', 'timeseries', 'prometheus', 'sum by (service) (rate(http_requests_total[5m]))'), panel('v', 'timeseries', 'prometheus', 'rate(http_requests_total{app="$app"}[5m])')]
    const r = buildCoverage({ workloads: [web], panels: ps, rules: [], rulesRead: true, columns: all })[0]
    expect(r.cells.requests.state).toBe('covered')
  })

  it('calls every cell unknown when the list of dashboards could not be read, never a gap', () => {
    const r = buildCoverage({ workloads: [web], panels: [], rules: [], rulesRead: true, panelsRead: false, columns: all })[0]
    expect(SIGNALS.map((s) => r.cells[s].state)).toEqual(SIGNALS.map(() => 'unknown'))
    expect(r.gaps).toBe(0)
  })

  it('does not count the gap of a signal with no column', () => {
    const r = buildCoverage({ workloads: [web], panels: [], rules: [], rulesRead: true, columns: { ...all, logs: false, dependencies: false } })[0]
    expect(r.gaps).toBe(4)
  })

  it('does not take a hidden-looking or other-store panel as a metric reading', () => {
    const r = buildCoverage({ workloads: [web], panels: [panel('t', 'traces', 'tempo', '{ resource.service.name = "web" }')], rules: [], rulesRead: true, columns: all })[0]
    expect(r.cells.dependencies.panels.map((p) => p.panel)).toEqual(['t'])
    expect(r.cells.requests.state).toBe('gap')
  })
})

describe('a query that filters by a job or a container it cannot place', () => {
  const restarts = { name: 'Restarts', query: 'kube_pod_container_status_restarts_total{job="kube-state-metrics"} > 3', labels: {} }
  const throttled = panel('cpu', 'timeseries', 'prometheus', 'sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{container="nginx"}[5m]))')

  it('leaves the cell unknown, not a gap, and counts nothing for it', () => {
    const [row] = buildCoverage({ workloads: [web], panels: [throttled], rules: [restarts], rulesRead: true, columns: all })
    expect(row.cells.errors).toMatchObject({ state: 'unknown', filtered: true, rules: [] })
    expect(row.cells.saturation).toMatchObject({ state: 'unknown', filtered: true, panels: [] })
    expect(row.cells.requests.state).toBe('gap')
    expect(row.untold).toEqual(['errors', 'saturation'])
    expect(row.gaps).toBe(4)
  })

  it('takes the workload a rule\'s own labels name', () => {
    const [row] = buildCoverage({ workloads: [web], panels: [], rules: [{ ...restarts, labels: { namespace: 'shop', deployment: 'web' } }], rulesRead: true, columns: all })
    expect(row.cells.errors.state).toBe('covered')
    expect(row.untold).toEqual([])
  })
})
