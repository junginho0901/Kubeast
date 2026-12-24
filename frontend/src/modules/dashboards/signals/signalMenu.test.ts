import { describe, expect, it } from 'vitest'

import type { ClusterFeatures, PrometheusStatus } from '@/services/api/types'
import { dashboardsModule } from '@/modules/dashboards/contract'
import { menuGroups, moduleRoutes, enabledModules, MODULES } from '@/modules/registry'
import type { MenuSwitch } from '@/modules/contract'
import { obsSourcesOf, type ObsInput } from '@/utils/obsSources'
import { obsMenuSwitches } from '@/utils/obsMenu'
import { metricsAddressNamespace, namespaceStarterQuery } from '../explore/exploreAddress'
import { TRACE_TABS, traceTabHref } from './traceTabs'
import { signalOn } from './signalOn'

const C = 'c1'
const up: PrometheusStatus = { available: true }
const down: PrometheusStatus = { available: false, source: 'none' }
const feat = (f: Partial<ClusterFeatures> = {}): ClusterFeatures => ({ prometheus: { enabled: true }, ...f })
const input = (over: Partial<ObsInput> = {}): ObsInput => ({ cluster: C, features: undefined, prometheus: undefined, permissionsReady: true, can: () => true, ...over })
const OTHERS: MenuSwitch[] = ['ai', 'alerts', 'cost', 'policyReports', 'investigations', 'hygiene', 'accessRequests', 'accessReview']

function lines(i: ObsInput): string[] {
  const on = { ...Object.fromEntries(OTHERS.map((s) => [s, true])), ...obsMenuSwitches(obsSourcesOf(i)) } as Record<MenuSwitch, boolean>
  return menuGroups(on, [dashboardsModule]).flatMap((g) => g.items.map((x) => x.href))
}

describe('one menu line per signal, only where the cluster has that source', () => {
  it('has no signal line with no source', () => {
    expect(lines(input({ features: feat(), prometheus: down }))).toEqual(['/dashboards'])
  })

  it('shows Metrics alone for a Prometheus alone', () => {
    expect(lines(input({ features: feat(), prometheus: up }))).toEqual(['/dashboards', '/explore', '/metrics'])
  })

  it('shows Logs and Traces for their stores, and only to a person who may read pods', () => {
    const f = feat({ logSearch: { enabled: true, clusters: [C] }, traceStore: { enabled: true, clusters: [C] } })
    expect(lines(input({ features: f, prometheus: down }))).toEqual(['/dashboards', '/explore', '/logs', '/traces'])
    expect(lines(input({ features: f, prometheus: up, can: () => false }))).toEqual(['/dashboards', '/explore', '/metrics'])
  })

  it('never shows Profiles while no server answer names a profile store', () => {
    const all = feat({ logSearch: { enabled: true, clusters: [C] }, traceStore: { enabled: true, clusters: [C] } })
    expect(lines(input({ features: all, prometheus: up }))).not.toContain('/profiles')
  })

  it('hides every signal line while the answers are not in', () => {
    expect(lines(input({ features: undefined }))).toEqual(['/dashboards'])
  })
})

describe('the signal routes', () => {
  it('serves exactly the four addresses while the module is on', () => {
    const paths = moduleRoutes(enabledModules(MODULES, ['console', 'dashboards'])).map((r) => r.path)
    expect(paths).toEqual(expect.arrayContaining(['metrics', 'logs', 'traces', 'profiles']))
  })

  it('draws the screen of a signal only for a cluster that has its source', () => {
    const f = feat({ traceStore: { enabled: true, clusters: [C] } })
    const s = obsSourcesOf(input({ features: f, prometheus: down }))
    expect([signalOn(s, 'metrics'), signalOn(s, 'logs'), signalOn(s, 'traces'), signalOn(s, 'profiles')]).toEqual([false, false, true, false])
  })
})

describe('the Metrics address', () => {
  it('takes from, to and a namespace', () => {
    expect(metricsAddressNamespace(new URLSearchParams('from=now-1h&to=now&namespace=apps'))).toEqual({ named: 'apps', refused: false })
    expect(metricsAddressNamespace(new URLSearchParams('from=1&to=2'))).toEqual({ named: '', refused: false })
    expect(metricsAddressNamespace(new URLSearchParams('namespace=A%20b'))).toEqual({ named: '', refused: true })
  })

  it('starts a query on the namespace with no more than its name in it', () => {
    expect(namespaceStarterQuery('apps')).toBe('sum by (pod) (container_memory_working_set_bytes{namespace="apps",container!=""})')
  })
})

describe('the Traces grouped views', () => {
  it('make one TraceQL metrics address each, keeping the range', () => {
    const cur = new URLSearchParams('from=now-6h&to=now&cluster=c1')
    for (const tab of TRACE_TABS) {
      const u = new URL(traceTabHref(tab, cur), 'https://x.invalid')
      expect(u.pathname).toBe('/traces')
      expect(u.searchParams.get('store')).toBe('tempo')
      expect(u.searchParams.get('expr')).toBe(tab.expr)
      expect(u.searchParams.get('from')).toBe('now-6h')
      expect(tab.expr).toMatch(/rate\(\)|quantile_over_time/)
    }
  })

  it('has two Messaging views grouped by the destination of messaging spans', () => {
    const m = TRACE_TABS.filter((t) => t.id.startsWith('messaging'))
    expect(m.map((t) => t.id)).toEqual(['messagingRate', 'messagingP95'])
    for (const t of m) expect(t.expr).toContain('by (span.messaging.destination.name)')
  })
})
