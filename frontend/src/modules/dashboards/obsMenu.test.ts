import { describe, expect, it } from 'vitest'
import type { ClusterFeatures, PrometheusStatus } from '@/services/api/types'
import { dashboardsModule } from '@/modules/dashboards/contract'
import { menuGroups } from '@/modules/registry'
import type { MenuSwitch } from '@/modules/contract'
import { obsSourcesOf, type ObsInput } from '@/utils/obsSources'
import { obsMenuSwitches } from '@/utils/obsMenu'

const C = 'c1'
const up: PrometheusStatus = { available: true }
const down: PrometheusStatus = { available: false, source: 'none' }
const feat = (f: Partial<ClusterFeatures> = {}): ClusterFeatures => ({ prometheus: { enabled: true }, ...f })
const input = (over: Partial<ObsInput> = {}): ObsInput => ({ cluster: C, features: undefined, prometheus: undefined, permissionsReady: true, can: () => true, ...over })

const OTHERS: MenuSwitch[] = ['ai', 'alerts', 'cost', 'policyReports', 'investigations', 'hygiene', 'accessRequests', 'accessReview']

// The hrefs of the observability group for the switches the sources give.
function lines(i: ObsInput): string[] {
  const on = { ...Object.fromEntries(OTHERS.map((s) => [s, true])), ...obsMenuSwitches(obsSourcesOf(i)) } as Record<MenuSwitch, boolean>
  return menuGroups(on, [dashboardsModule]).flatMap((g) => g.items.map((x) => x.href))
}

describe('the Explore line follows the sources of the cluster', () => {
  it('has no Explore line in a cluster with no source', () => {
    expect(lines(input({ features: feat(), prometheus: down }))).toEqual(['/dashboards'])
    expect(lines(input({ features: feat({ prometheus: { enabled: false } }) }))).toEqual(['/dashboards'])
  })

  it('shows Explore with a Prometheus alone, whatever the person may read of pods', () => {
    expect(lines(input({ features: feat(), prometheus: up, can: () => false }))).toEqual(['/dashboards', '/explore', '/metrics'])
  })

  it('shows Explore for a log or trace store only to a person who may read pods', () => {
    const logs = feat({ logSearch: { enabled: true, clusters: [C] } })
    const traces = feat({ traceStore: { enabled: true, clusters: [C] } })
    expect(lines(input({ features: logs, prometheus: down }))).toEqual(['/dashboards', '/explore', '/logs'])
    expect(lines(input({ features: traces, prometheus: down }))).toEqual(['/dashboards', '/explore', '/traces'])
    expect(lines(input({ features: logs, prometheus: down, can: () => false }))).toEqual(['/dashboards'])
    expect(lines(input({ features: traces, prometheus: down, can: () => false }))).toEqual(['/dashboards'])
    expect(lines(input({ features: logs, prometheus: down, permissionsReady: false }))).toEqual(['/dashboards'])
  })

  it('hides the line while the answers have not come in or could not be read', () => {
    expect(lines(input({ features: undefined }))).toEqual(['/dashboards'])
    expect(lines(input({ features: feat(), prometheus: undefined }))).toEqual(['/dashboards'])
    expect(lines(input({ features: feat(), prometheus: up, featuresFailed: true }))).toEqual(['/dashboards'])
  })

  it('gives each signal its own switch', () => {
    const s = obsMenuSwitches(obsSourcesOf(input({ features: feat({ logSearch: { enabled: true, clusters: [C] } }), prometheus: up })))
    expect(s).toEqual({ obsAny: true, obsMetrics: true, obsLogs: true, obsTraces: false, obsProfiles: false })
    expect(obsMenuSwitches(obsSourcesOf(input({ features: feat(), prometheus: down })))).toEqual({ obsAny: false, obsMetrics: false, obsLogs: false, obsTraces: false, obsProfiles: false })
  })
})
