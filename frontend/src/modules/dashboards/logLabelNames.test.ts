import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { useObsSources } from '@/hooks/useObsSources'
import { obsSourcesOf } from '@/utils/obsSources'
import { logNamesOf, NO_LOG_NAMES, PLAIN_LOG_NAMES, type LogNames } from '@/utils/logNames'
import { injectFilters, type AdhocFilter } from './adhoc'
import { examplesFor } from './edit/builder/patterns'
import { correlationsFor } from './explore/correlate'
import { queryExample } from './explore/queryExample'
import type { Frame } from './queries'
import type { Panel } from './model'
import type { HeatGrid } from './panels/distribution'
import { presetsOf, type PresetInput } from './panels/heatmapSelect'
import { navEntriesOf, type NavEnv } from './panels/valueNav'
import { useProbeStoresOff } from './useProbeStoresOff'

// A screen writes a log query with the label names the server says for the cluster: the plain ones where the server
// says none (an older one), the store's where it says them, and nothing where it says "".

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'here' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: { '*': ['resource.pod.read'] } }) }))

const K8S: LogNames = { namespace: 'k8s_namespace_name', pod: 'k8s_pod_name', container: 'k8s_container_name' }
const NONE = NO_LOG_NAMES
const feat = (labels?: LogNames) => ({ logSearch: { enabled: true, clusters: ['c'], ...(labels ? { labels } : {}) } })

describe('the label names the server says', () => {
  it('are the plain ones when it says none, else what it says', () => {
    expect(logNamesOf(feat() as never)).toEqual(PLAIN_LOG_NAMES)
    expect(logNamesOf(undefined)).toEqual(PLAIN_LOG_NAMES)
    expect(logNamesOf(feat(K8S) as never)).toEqual(K8S)
    expect(logNamesOf(feat(NONE) as never)).toEqual(NONE)
  })

  it('are those of the cluster asked about, not of the chosen one', () => {
    const qc = new QueryClient()
    qc.setQueryData(['cluster-features', 'here'], feat(PLAIN_LOG_NAMES))
    qc.setQueryData(['cluster-features', 'other'], feat(K8S))
    const seen: LogNames[] = []
    function Probe() {
      seen.push(useObsSources('other', { metrics: false, enabled: false }).logs.names, useProbeStoresOff('other').logNames)
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
    expect(seen.slice(-2)).toEqual([K8S, K8S])
  })
})

describe('the log queries the screens write', () => {
  const logsOf = (names: LogNames | undefined, field: { name: 'namespace' | 'pod' | 'container'; value: string }) =>
    correlationsFor(field, 'prometheus', ['prometheus', 'loki'], names).find((x) => x.kind === 'logs')?.expr

  it('from a value: the plain names as before, the store names, and no entry without a name', () => {
    expect(logsOf(undefined, { name: 'namespace', value: 'apps' })).toBe('{namespace="apps"}')
    expect(logsOf(PLAIN_LOG_NAMES, { name: 'pod', value: 'web-1' })).toBe('{pod="web-1"}')
    expect(logsOf(K8S, { name: 'namespace', value: 'apps' })).toBe('{k8s_namespace_name="apps"}')
    expect(logsOf(K8S, { name: 'pod', value: 'web-1' })).toBe('{k8s_pod_name="web-1"}')
    expect(logsOf(NONE, { name: 'namespace', value: 'apps' })).toBeUndefined()
    expect(logsOf({ ...K8S, pod: '' }, { name: 'pod', value: 'web-1' })).toBeUndefined()
    expect(logsOf(undefined, { name: 'container', value: 'app' })).toBe('{container="app"}')
    expect(logsOf(K8S, { name: 'container', value: 'app' })).toBe('{k8s_container_name="app"}')
    expect(logsOf(NONE, { name: 'container', value: 'app' })).toBeUndefined()
  })

  const nav = (logNames?: LogNames): NavEnv => ({
    offered: ['prometheus', 'loki'], from: 'prometheus', metrics: true, range: { fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000 }, stepMs: 15_000,
    expr: 'up', openTrace: () => {}, ...(logNames ? { logNames } : {}),
  })
  const labels = { namespace: 'apps', pod: 'web-1' }
  const row = { valueText: '3', valueRaw: '3', valueNumeric: '3', fieldName: 'm', labels, seriesName: 'm', valueTime: '1700000600000', stepMs: 60_000 }
  const logsExpr = (n?: LogNames) => {
    const e = navEntriesOf(labels, row, nav(n), 'kind-a').find((x) => x.id === 'logs')
    return e && new URL(e.href ?? '', 'https://console.invalid').searchParams.get('expr')
  }

  it('from a panel value: the pod narrowed by its namespace in the same names', () => {
    expect(logsExpr()).toBe('{pod="web-1",namespace="apps"}')
    expect(logsExpr(K8S)).toBe('{k8s_pod_name="web-1",k8s_namespace_name="apps"}')
    expect(logsExpr(NONE)).toBeUndefined()
  })

  it('from a heatmap area: the logs entry only with a namespace name', () => {
    const rows = [0.1, 1].map((u) => ({ label: String(u), upper: u }))
    const frame: Frame = { refId: 'A', name: 'a', labels: { namespace: 'shop' }, times: [100], values: [1] }
    const exprOf = (logSearch: object) => {
      const sources = sourcesOfLogs(logSearch)
      const i: PresetInput = { panel: { kind: 'heatmap', queries: [] } as unknown as Panel, cluster: 'c', sources, grid: { times: [100, 160], rows } as unknown as HeatGrid, frames: [frame], unit: 's', selection: { c0: 0, c1: 1, r0: 0, r1: 1 }, fromMs: 0, toMs: 400_000 }
      const p = presetsOf(i).find((x) => x.id === 'logs')
      return p && new URLSearchParams(p.href.split('?')[1]).get('expr')
    }
    expect(exprOf(feat().logSearch)).toBe('{namespace="shop"}')
    expect(exprOf(feat(K8S).logSearch)).toBe('{k8s_namespace_name="shop"}')
    expect(exprOf(feat(NONE).logSearch)).toBeUndefined()
  })

  it('in the examples and the hint: the store names, none without a name', () => {
    const of = (ns: string) => [`{${ns}=~".+"} |= "error"`, `sum by (${ns}) (rate({${ns}=~".+"}[5m]))`, `sum by (level) (count_over_time({${ns}=~".+"} [5m]))`]
    expect(examplesFor('loki').map((e) => e.expr)).toEqual(of('namespace'))
    expect(examplesFor('loki', K8S).map((e) => e.expr)).toEqual(of('k8s_namespace_name'))
    expect(examplesFor('loki', NONE)).toEqual([])
    const t = ((key: string, o?: { selector?: string }) => (o?.selector ? `${o.selector} |= "error"` : key)) as never
    expect(queryExample(t, 'loki')).toBe('{namespace="web"} |= "error"')
    expect(queryExample(t, 'loki', K8S)).toBe('{k8s_namespace_name="web"} |= "error"')
    expect(queryExample(t, 'loki', NONE)).toBe('')
  })

  const one = (key: string, operator: string, values: string[]): AdhocFilter => ({ key, operator, value: values[0], ...(operator.endsWith('|') ? { values } : {}) })

  it('says no name while the features are not in', () => {
    expect(obsSourcesOf({ cluster: 'c', permissionsReady: true, can: () => true, features: undefined, prometheus: undefined }).logs.names).toEqual(NONE)
  })

  it('under a filter: namespace, pod and container take the store names, the meaning and every other key stay', () => {
    for (const [operator, values] of [['=', ['apps']], ['!=', ['apps']], ['=~', ['ap.*']], ['!~', ['ap.*']], ['=|', ['apps', 'web']], ['!=|', ['apps', 'web']]] as const) {
      const plain = injectFilters('loki', '{app="a"}', [one('namespace', operator, [...values])])
      expect(plain).toContain('namespace')
      const named = injectFilters('loki', '{app="a"}', [one('namespace', operator, [...values])], K8S)
      expect(named).toBe(plain.replace('namespace', 'k8s_namespace_name'))
      // a filter already in the store's name is left as it is
      expect(injectFilters('loki', '{app="a"}', [one('k8s_namespace_name', operator, [...values])], K8S)).toBe(named)
    }
    expect(injectFilters('loki', '{app="a"}', [one('pod', '=', ['p'])], K8S)).toContain('k8s_pod_name="p"')
    expect(injectFilters('loki', '{app="a"}', [one('container', '=', ['app'])], K8S)).toBe('{app="a",k8s_container_name="app"}')
    expect(injectFilters('loki', '{app="a"}', [one('container', '=', ['app'])])).toBe('{app="a",container="app"}')
    expect(injectFilters('loki', '{app="a"}', [one('level', '=', ['error'])], K8S)).toBe(injectFilters('loki', '{app="a"}', [one('level', '=', ['error'])]))
    // no name told: the filter is not dropped, which would widen the read
    expect(injectFilters('loki', '{app="a"}', [one('namespace', '=', ['apps'])], NONE)).toContain('namespace="apps"')
  })

  it('leaves the metrics and the VictoriaLogs queries as they were', () => {
    const f = [one('namespace', '=', ['apps'])]
    expect(injectFilters('prometheus', 'up', f, K8S)).toBe(injectFilters('prometheus', 'up', f))
    expect(injectFilters('victorialogs', '*', f, K8S)).toBe('*')
  })
})

function sourcesOfLogs(logSearch: object) {
  return obsSourcesOf({ cluster: 'c', permissionsReady: true, can: () => true, features: { logSearch } as never, prometheus: undefined })
}
