import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { looksAt, matchersOf, metricNamesOf, signalsOf } from './classify'

const web = { namespace: 'shop', name: 'web' }

// the AI builder reads a draft's signals the same way (services/ai-service .../ai/dashboard_signals.py signals_of)
const signalCases = JSON.parse(readFileSync('src/modules/dashboards/coverage/signals.cases.json', 'utf8')) as { store: string; expr: string; kind?: string; signals: string[] }[]

describe('what a query speaks of', () => {
  it('reads the label matchers of any quoting', () => {
    expect(matchersOf(`up{job="a", pod=~'b-.*', x!="" , y!~\`z\`}`)).toEqual([
      { label: 'job', op: '=', value: 'a' }, { label: 'pod', op: '=~', value: 'b-.*' }, { label: 'x', op: '!=', value: '' }, { label: 'y', op: '!~', value: 'z' },
    ])
  })

  it('leaves out functions, keywords and the labels of by clauses', () => {
    expect(metricNamesOf('sum by (pod) (rate(http_requests_total{app="web"}[5m])) / on (pod) group_left kube_pod_info')).toEqual(['http_requests_total', 'kube_pod_info'])
  })

  it('answers the cases the AI builder is held to', () => {
    for (const c of signalCases) expect(signalsOf(c.store, c.expr, c.kind), c.expr).toEqual(c.signals)
  })

  it('places the six signals', () => {
    expect(signalsOf('prometheus', 'sum(rate(http_requests_total{app="web"}[5m]))')).toEqual(['requests'])
    expect(signalsOf('prometheus', 'sum(rate(http_requests_total{app="web",code=~"5.."}[5m]))')).toEqual(['errors'])
    expect(signalsOf('prometheus', 'histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{app="web"}[5m])))')).toEqual(['latency'])
    expect(signalsOf('', 'rate(container_cpu_cfs_throttled_periods_total{pod=~"web-.*"}[5m])')).toEqual(['saturation'])
    expect(signalsOf('prometheus', 'kube_pod_container_status_restarts_total{pod=~"web-.*"}')).toEqual(['errors'])
    expect(signalsOf('prometheus', 'kube_pod_container_resource_requests{resource="cpu"}')).toEqual(['saturation'])
    expect(signalsOf('loki', '{app="web"} |= "timeout"')).toEqual(['logs'])
    expect(signalsOf('tempo', '{ resource.service.name = "web" }')).toEqual(['dependencies'])
    expect(signalsOf('prometheus', 'sum(rate(envoy_cluster_upstream_rq_total{app="web"}[5m]))')).toContain('dependencies')
    expect(signalsOf('prometheus', 'node_load1')).toEqual([])
    expect(signalsOf('prometheus', 'up', 'nodeGraph')).toEqual(['dependencies'])
  })
})

describe('whether a query looks at a workload', () => {
  it('needs the namespace to be let through', () => {
    expect(looksAt('x_total{namespace="shop", app="web"}', web)).toBe('named')
    expect(looksAt('x_total{namespace="other", app="web"}', web)).toBeNull()
    expect(looksAt('x_total{namespace!="shop", app="web"}', web)).toBeNull()
    expect(looksAt('x_total{namespace=~"sh.*", app="web"}', web)).toBe('named')
  })

  it('names a workload by its label or by the start of its pods', () => {
    expect(looksAt('x{deployment="web"}', web)).toBe('named')
    expect(looksAt('x{deployment="web2"}', web)).toBeNull()
    expect(looksAt('x{pod=~"web-.*"}', web)).toBe('named')
    expect(looksAt('x{pod=~"web2-.*"}', web)).toBeNull()
    expect(looksAt('x{pod="web-5d9f7c8b6d-x7k2p"}', web)).toBe('named')
    expect(looksAt('x{container="web", pod=~"api-.*"}', web)).toBeNull()
  })

  it('does not say no to a job or a container filter it cannot place: the query may read this workload', () => {
    expect(looksAt('kube_pod_container_status_restarts_total{job="kube-state-metrics"} > 3', web)).toBe('unclear')
    expect(looksAt('rate(container_cpu_cfs_throttled_periods_total{job="kubelet", namespace="shop"}[5m])', web)).toBe('unclear')
    expect(looksAt('sum(rate(http_requests_total{job="shop-frontend"}[5m]))', web)).toBe('unclear')
    expect(looksAt('sum by (pod) (x{container="nginx"})', web)).toBe('unclear')
    // the exporter's job says nothing of a workload: the rest of the query is read without it
    expect(looksAt('sum by (pod) (x{job="kubelet", container!=""})', web)).toBe('grouped')
    expect(looksAt('sum(x{job="kube-state-metrics"})', web)).toBeNull()
    expect(looksAt('kube_deployment_status_replicas{job="kube-state-metrics", deployment="web"}', web)).toBe('named')
    expect(looksAt('x{container="app", pod=~"web-.*"}', web)).toBe('named')
    // another workload or namespace by name is a sure no
    expect(looksAt('x{job="kubelet", deployment="api"}', web)).toBeNull()
    expect(looksAt('x{job="shop-frontend", namespace="other"}', web)).toBeNull()
  })

  it('takes a variable as every workload, and a match-all regex as none in particular', () => {
    expect(looksAt('x{deployment="$deployment"}', web)).toBe('variable')
    expect(looksAt('x{deployment=~"${workload}"}', web)).toBe('variable')
    expect(looksAt('x{namespace="shop", container=~".+"}', web)).toBe('grouped')
    expect(looksAt('sum(x{namespace="shop", container!="POD"})', web)).toBeNull()
  })

  it('takes an expression that groups by a workload label as every workload it keeps', () => {
    expect(looksAt('sum by (pod) (rate(x[5m]))', web)).toBe('grouped')
    expect(looksAt('sum by (namespace) (rate(x[5m]))', web)).toBeNull()
    expect(looksAt('sum(rate(x[5m]))', web)).toBeNull()
    expect(looksAt('rate(x[5m])', web)).toBeNull()
    expect(looksAt('rate(x{container=~".+"}[5m])', web)).toBe('grouped')
    expect(looksAt('sum by (deployment) (x{namespace="other"})', web)).toBeNull()
  })

  it('does not place a query that names no workload label: a node metric, a bare counter, a grouping by a service of other metrics', () => {
    expect(looksAt('node_memory_MemAvailable_bytes', web)).toBeNull()
    expect(looksAt('rate(node_cpu_seconds_total{mode="idle"}[5m])', web)).toBeNull()
    expect(looksAt('kube_pod_container_status_restarts_total', web)).toBeNull()
    // grouped by a workload label is only "grouped": the build does not call it a cover
    expect(looksAt('sum by (service) (rate(http_requests_total[5m]))', web)).toBe('grouped')
  })

  it('does not run an over-long or broken pattern', () => {
    expect(looksAt(`x{app=~"${'a|'.repeat(150)}web"}`, web)).toBeNull()
    expect(looksAt('x{app=~"(web"}', web)).toBeNull()
  })
})

describe('the OpenTelemetry k8s_* labels a log store writes', () => {
  const w = { namespace: 'shop', name: 'cart' }

  it('name a workload as pod and deployment do', () => {
    for (const expr of [
      '{k8s_namespace_name="shop",k8s_deployment_name="cart"}',
      '{k8s_namespace_name="shop",k8s_pod_name=~"cart-.*"}',
      '{k8s_namespace_name="shop",k8s_container_name="cart"}',
    ]) {
      expect(looksAt(expr, w), expr).toBe('named')
    }
    expect(looksAt('{k8s_namespace_name="shop",k8s_deployment_name="other"}', w)).toBeNull()
  })

  it('group by them as by pod', () => {
    expect(looksAt('sum by (k8s_pod_name) (rate({k8s_namespace_name="shop"}[5m]))', w)).toBe('grouped')
  })
})
