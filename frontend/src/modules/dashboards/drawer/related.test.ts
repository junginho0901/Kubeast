import { describe, expect, it } from 'vitest'

import type { DrawerTabContext } from '@/modules/contract'
import type { ClusterFeatures, PrometheusStatus } from '@/services/api/types'
import { obsSourcesOf } from '@/utils/obsSources'
import { dashboardsModule } from '../contract'
import { nodeAddresses, relatedPanels, relatedShown, RELATED_TAB_ID } from './related'
import { relatedLayer } from './relatedLayer'

// 10-3: the tab is in a drawer only where every answer it needs is "yes" (an answer not in yet is "no"), and its panels
// are one read each, made by the frame the dashboards draw with.

const features = (f: Partial<ClusterFeatures> = {}): ClusterFeatures => ({ prometheus: { enabled: true }, ...f })
const up: PrometheusStatus = { available: true }
const ctx = (kind: string, over: { features?: ClusterFeatures; prometheus?: PrometheusStatus; held?: string[]; ready?: boolean } = {}): DrawerTabContext => {
  const held = new Set(over.held ?? ['resource.dashboard.read', 'resource.pod.read', 'resource.objects.read'])
  const can = (p: string) => held.has(p)
  const obs = obsSourcesOf({ cluster: 'c1', features: 'features' in over ? over.features : features(), prometheus: 'prometheus' in over ? over.prometheus : up, permissionsReady: over.ready ?? true, can })
  return { kind, namespace: kind === 'Node' ? undefined : 'shop', obs, can }
}

describe('the Related panels tab is in the drawer', () => {
  it('only for a Pod or a Node, with a metrics store, the module key and the object key', () => {
    expect(relatedShown(ctx('Pod'))).toBe(true)
    expect(relatedShown(ctx('Node'))).toBe(true)
    expect(relatedShown(ctx('Deployment'))).toBe(false)
    expect(relatedShown(ctx('Pod', { held: ['resource.pod.read'] }))).toBe(false)
    expect(relatedShown(ctx('Pod', { held: ['resource.dashboard.read'] }))).toBe(false)
    expect(relatedShown(ctx('Node', { held: ['resource.dashboard.read', 'resource.pod.read'] }))).toBe(false)
  })

  it('never on a guess: no features, no Prometheus answer, a failed or an off Prometheus', () => {
    expect(relatedShown(ctx('Pod', { features: undefined }))).toBe(false)
    expect(relatedShown(ctx('Pod', { prometheus: undefined }))).toBe(false)
    expect(relatedShown(ctx('Pod', { prometheus: { available: false, source: 'none' } }))).toBe(false)
    expect(relatedShown(ctx('Pod', { features: features({ prometheus: { enabled: false } }) }))).toBe(false)
  })

  it('leaves a Node out for a grant limited to namespaces (its series have no namespace), not a Pod', () => {
    const limited = features({ prometheus: { enabled: true, namespaceLimited: true } })
    expect(relatedShown(ctx('Node', { features: limited }))).toBe(false)
    expect(relatedShown(ctx('Pod', { features: limited }))).toBe(true)
  })

  it('is the first of the two tabs the module registers, named relatedPanels, between Info and YAML (App map is the second)', () => {
    expect(dashboardsModule.drawerTabs?.map((t) => [t.id, t.order])).toEqual([[RELATED_TAB_ID, 15], ['appMap', 17]])
    expect(RELATED_TAB_ID).toBe('relatedPanels')
    expect(dashboardsModule.drawerTabs?.[0].when).toBe(relatedShown)
  })
})

describe('the panels of an object', () => {
  it("are a Pod's CPU and memory, by container, of its own namespace and name", () => {
    const [cpu, memory] = relatedPanels('Pod', 'web-1', 'shop')
    expect(cpu.panel.queries?.[0].expr).toBe('sum by (container) (rate(container_cpu_usage_seconds_total{namespace="shop",pod="web-1",container!="",container!="POD"}[5m]))')
    expect(memory.panel.queries?.[0].expr).toContain('container_memory_working_set_bytes{namespace="shop",pod="web-1"')
    expect([cpu, memory].every((p) => p.panel.kind === 'timeseries' && p.panel.queries?.length === 1 && p.panel.queries[0].store === 'prometheus')).toBe(true)
  })

  it('write a name as a string, so a quote in it does not leave the selector', () => {
    const [cpu] = relatedPanels('Pod', 'a"b', 'shop')
    expect(cpu.panel.queries?.[0].expr).toContain('pod="a\\"b"')
  })

  it("are a Node's CPU, memory and load, selected by its name and the addresses its row held", () => {
    const row = { status: { addresses: [{ type: 'InternalIP', address: '10.0.0.5' }, { type: 'Hostname', address: 'n1' }] } }
    expect(nodeAddresses(row)).toEqual(['10.0.0.5'])
    expect(nodeAddresses(undefined)).toEqual([])
    const panels = relatedPanels('Node', 'n1', undefined, row)
    expect(panels.map((p) => p.title)).toEqual(['dashboards.related.cpu', 'dashboards.related.memory', 'dashboards.related.load'])
    expect(panels[0].panel.queries?.[0].expr).toContain('10\\\\.0\\\\.0\\\\.5')
  })

  it('are none for another kind, or a Pod with no namespace', () => {
    expect(relatedPanels('Deployment', 'web', 'shop')).toEqual([])
    expect(relatedPanels('Pod', 'web-1', undefined)).toEqual([])
  })
})

describe('what the drawer tells the floating chat of them', () => {
  it('is their states and counts, never a value or a query', () => {
    const layer = relatedLayer({ kind: 'Pod', name: 'web-1', namespace: 'shop', cluster: 'c1', fromMs: 1, toMs: 3_600_001 }, {
      'related-1': { title: 'CPU', kind: 'timeseries', state: 'shown', series: 2, queries: [{ ref: 'A', expr: 'secret-looking' }] } as never,
      'related-2': { title: 'Memory', kind: 'timeseries', state: 'no_data' },
    })
    expect(layer.source).toBe('RelatedPanels')
    expect(layer.summary).toBe('Related panels of Pod web-1 (shop) on c1 · the last hour · 2 panels: 1 shown, 1 no data')
    expect(layer.data?.panel_states).toEqual({ shown: 1, no_data: 1 })
    expect(JSON.stringify(layer.data)).not.toContain('secret-looking')
  })
})
