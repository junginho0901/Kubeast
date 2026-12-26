import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { correlationsFor } from '@/modules/dashboards/explore/correlate'
import { scopeFilter, summaryPlan } from '@/modules/dashboards/panels/heatmapSelect'
import { navEntriesOf, type NavEnv } from '@/modules/dashboards/panels/valueNav'
import { obsSourcesOf, type ObsInput } from '@/utils/obsSources'
import { PLAIN_ATTRIBUTE, traceNamespaceKey } from '@/utils/traceNames'

// A cluster that names its namespace attribute otherwise is searched by that name, in every query a screen writes.

const input = (namespaceAttribute?: string): ObsInput => ({
  cluster: 'c',
  features: { traceStore: { enabled: true, clusters: ['c'], namespaceAttribute } } as ObsInput['features'],
  prometheus: undefined,
  permissionsReady: true,
  can: () => true,
})

const nav = (traceNamespace?: string): NavEnv => ({ offered: ['prometheus', 'tempo'], from: 'prometheus', metrics: false, range: { fromMs: 1_000, toMs: 2_000 }, stepMs: 15_000, traceNamespace })
const exprs = (env: NavEnv) => navEntriesOf({ namespace: 'n1', pod: 'p1' }, {} as never, env, 'c').filter((e) => e.id === 'traces').map((e) => new URL(e.href!, 'http://x').searchParams.get('expr'))

describe('the namespace attribute of a cluster\'s traces', () => {
  it('is read from the features', () => {
    expect(obsSourcesOf(input('team.space')).traces.namespaceAttribute).toBe('team.space')
    expect(obsSourcesOf(input()).traces.namespaceAttribute).toBeUndefined()
  })

  it('is what a correlation, a value\'s menu and a heatmap area filter by', () => {
    expect(correlationsFor({ name: 'namespace', value: 'n1' }, 'prometheus', ['prometheus', 'tempo'], undefined, 'team.space').map((c) => c.expr)).toEqual(['{ resource.team.space = "n1" }'])
    expect(exprs(nav('team.space'))).toEqual(['{ resource.k8s.pod.name = "p1" && resource.team.space = "n1" }'])
    expect(scopeFilter({ namespace: 'n1' }, 'team.space')).toEqual(['resource.team.space = "n1"'])
  })

  it('is the usual one when none is told, or the told one cannot be written', () => {
    for (const said of [undefined, '', 'a b" || true']) {
      expect(scopeFilter({ namespace: 'n1' }, said), String(said)).toEqual(['resource.k8s.namespace.name = "n1"'])
      expect(exprs(nav(said))).toEqual(['{ resource.k8s.pod.name = "p1" && resource.k8s.namespace.name = "n1" }'])
    }
  })

  it('narrows the summary of a heatmap area', () => {
    const grid = { times: [100, 160, 220, 280], rows: [0.1, 0.5, 1].map((u) => ({ label: String(u), upper: u })), cells: [], max: 1, fromLe: true, turned: true, folded: false, notes: [] }
    const frames = [{ refId: 'A', name: 'a', labels: { namespace: 'n1' }, times: [100], values: [1] }]
    const plan = summaryPlan({ panel: { kind: 'heatmap' } as never, cluster: 'c', sources: obsSourcesOf(input('team.space')), grid: grid as never, frames, unit: 's', selection: { c0: 1, c1: 2, r0: 1, r1: 2 }, fromMs: 0, toMs: 400_000 })
    expect(plan?.q).toContain('resource.team.space = "n1"')
  })
})

describe('a name the server takes', () => {
  it('is one the screen takes: the same rule as the server\'s', () => {
    const go = readFileSync(new URL('../../../../services/pkg/cluster/labelnames.go', import.meta.url), 'utf8')
    const server = /traceAttribute\s*=\s*regexp\.MustCompile\(`([^`]+)`\)/.exec(go)?.[1]
    // Go writes the dash escaped inside the class, which means the same
    expect(PLAIN_ATTRIBUTE.source).toBe(server?.replace('\\-', '-'))
    expect(traceNamespaceKey('2nd.space')).toBe('resource.2nd.space')
  })
})

describe('the traces entry of a value on a Jaeger cluster', () => {
  const jaeger = (labels: Record<string, string>) => navEntriesOf(labels, {} as never, { ...nav(), traceJaeger: true }, 'c').filter((e) => e.id === 'traces')

  it('reads by the service the labels name', () => {
    const [entry, ...rest] = jaeger({ namespace: 'n1', pod: 'p1', service: 'web' })
    expect(rest).toEqual([])
    expect(entry.field).toBe('service')
    expect(new URL(entry.href!, 'http://x').searchParams.get('expr')).toBe('{ resource.service.name = "web" }')
  })

  it('has no address without a service, and says why', () => {
    expect(jaeger({ namespace: 'n1', pod: 'p1' })).toEqual([{ id: 'traces', field: 'pod', why: 'jaeger' }])
    expect(jaeger({ namespace: 'n1' })).toEqual([{ id: 'traces', field: 'namespace', why: 'jaeger' }])
  })
})
