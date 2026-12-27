import { describe, expect, it } from 'vitest'

import type { DrawerTabContext } from '@/modules/contract'
import type { ClusterFeatures, PrometheusStatus } from '@/services/api/types'
import { obsSourcesOf } from '@/utils/obsSources'
import type { CallEdge, CallEnd, CallsAnswer } from '../panels/consoleReads'
import { appGraphOf, appId, appMapAddress, appMapLayer, appMapView, selfCalls, sideOf, toldOf, type AppMapAnswer } from './appMap'
import { appMapShown } from './appMapShown'

const ID = appId('Deployment', 'shop', 'web')
const end = (name: string, over: Partial<CallEnd> = {}): CallEnd => ({ id: appId('Deployment', 'shop', name), namespace: 'shop', kind: 'Deployment', name, ...over })
const edge = (from: CallEnd, to: CallEnd, over: Partial<CallEdge> = {}): CallEdge => ({ from, to, sources: ['traces'], requests: 10, errors: 0, error_ratio: 0, ...over })
const web = end('web')
const calls = (edges: CallEdge[], over: Partial<CallsAnswer> = {}): CallsAnswer => ({ available: true, sources: [{ source: 'traces', read: true }, { source: 'hubble', read: true }], paths: [], suspects: [], edges, edges_total: edges.length, ...over })
const graph = { nodes: [{ id: ID, kind: 'Deployment', name: 'web', namespace: 'shop', status: 'Available', health: 'ok' as const, ready: '3/3' }], edges: [], forbidden: [] as string[] }
const answer = (c: CallsAnswer | null, over: Partial<AppMapAnswer> = {}): AppMapAnswer => ({ calls: c, ...graph, ...over })

describe('the two sides of an app', () => {
  it('puts the busiest first and counts the failing calls', () => {
    const e = [edge(end('a'), web, { requests: 5 }), edge(end('b'), web, { requests: 50, errors: 5, error_ratio: 0.1 }), edge(web, end('c'), { requests: 7 })]
    const callers = sideOf(e, ID, 'in')
    expect(callers.peers.map((p) => p.label)).toEqual(['b', 'a'])
    expect(callers.failing).toBe(1)
    expect(callers.peers[0]).toMatchObject({ failing: true, token: 'state-crit', ratio: 0.1 })
    expect(sideOf(e, ID, 'out').peers.map((p) => p.label)).toEqual(['c'])
  })

  it('leaves a call to itself out of the boxes and counts it apart', () => {
    const e = [edge(web, web, { requests: 4 }), edge(end('a'), web)]
    expect(sideOf(e, ID, 'in').peers.map((p) => p.label)).toEqual(['a'])
    expect(sideOf(e, ID, 'out').peers).toEqual([])
    expect(selfCalls(e, ID)).toBe(4)
  })

  it('keeps an end the source named no pod for, without a name', () => {
    const e = [edge({ id: 'outside:db', outside: 'db' }, web), edge({ unnamed: true }, web, { requests: 3 })]
    const peers = sideOf(e, ID, 'in').peers
    expect(peers.find((p) => p.outside)).toMatchObject({ label: 'db', kind: 'outside', centerable: false })
    expect(peers.find((p) => p.unnamed)).toMatchObject({ label: '', centerable: false })
  })

  it('adds the lines two sources drew between the same ends and says a failure count only when both knew it', () => {
    const e = [edge(end('a'), web, { requests: 10, errors: 1, error_ratio: 0.1 }), edge(end('a'), web, { sources: ['hubble'], requests: 30, errors: null, error_ratio: null, p90_ms: 80 })]
    const [p] = sideOf(e, ID, 'in').peers
    expect(p).toMatchObject({ requests: 40, errors: null, ratio: null, p90Ms: 80 })
  })

  it('offers a box as the next middle only for a workload kind with a namespace', () => {
    const e = [edge(end('a'), web), edge(end('s', { kind: 'Service', id: 'Service/shop/s' }), web)]
    const by = Object.fromEntries(sideOf(e, ID, 'in').peers.map((p) => [p.label, p.centerable]))
    expect(by).toEqual({ a: true, s: false })
  })
})

describe('the pods of an app', () => {
  const pod = (name: string, health: 'ok' | 'warn' | 'error', extra = {}) => ({ id: `Pod/shop/${name}`, kind: 'Pod', name, namespace: 'shop', status: health === 'ok' ? 'Running' : 'CrashLoopBackOff', health, nodeName: 'n1', ...extra })
  const rs = { id: 'ReplicaSet/shop/web-1', kind: 'ReplicaSet', name: 'web-1', namespace: 'shop', status: 'Active' }
  it('follows the owns lines through the ReplicaSet, the ones that need a look first, a folded box as its members', () => {
    const nodes = [...graph.nodes, rs, pod('web-1-b', 'ok'), pod('web-1-a', 'error'), pod('grp', 'ok', { group: true, count: 2, members: ['web-1-c', 'web-1-d'] })]
    const edges = [{ source: ID, target: rs.id, type: 'owns' as const }, ...['web-1-b', 'web-1-a', 'grp'].map((n) => ({ source: rs.id, target: `Pod/shop/${n}`, type: 'owns' as const })), { source: 'Service/shop/s', target: 'Pod/shop/other', type: 'selects' as const }]
    const g = appGraphOf(nodes, edges, ID)
    expect(g.pods.map((p) => p.name)).toEqual(['web-1-a', 'web-1-b', 'web-1-c', 'web-1-d'])
    expect(g.pods[0]).toMatchObject({ health: 'error', node: 'n1' })
    expect(g.app).toMatchObject({ name: 'web', ready: '3/3' })
  })
  it('has no app when the graph does not hold it, and says pods were not listed rather than none', () => {
    expect(appGraphOf([], [], ID).app).toBeNull()
    expect(appGraphOf(graph.nodes, [], ID, ['Pod'])).toMatchObject({ pods: [], podsForbidden: true })
  })
})

describe('what the screen tells the chat', () => {
  it('says the counts, and the sources not read with their reasons', () => {
    const c = calls([edge(end('a'), web), edge(web, end('b'), { errors: 2, error_ratio: 0.2 })], { sources: [{ source: 'traces', read: true }, { source: 'hubble', read: false, reason: 'permission' }] })
    expect(toldOf(appMapView(answer(c), ID))).toEqual({ state: 'shown', callers: 1, callees: 1, failing: 1, pods: 0, unread: ['hubble: permission'] })
  })
  it('passes on what the metrics store warns of the calls', () => {
    const v = appMapView(answer(calls([], { warnings: ['This store holds several clusters'] })), ID)
    expect(toldOf(v).store_warnings).toEqual(['This store holds several clusters'])
    expect(toldOf(appMapView(answer(calls([])), ID)).store_warnings).toBeUndefined()
  })
  it('says an app not in the graph, and a call graph that is off, in those words', () => {
    expect(toldOf(appMapView(answer(calls([]), { nodes: [] }), ID))).toEqual({ state: 'not_in_graph' })
    expect(toldOf(appMapView(answer(null), ID)).state).toBe('calls_off: off')
    expect(toldOf(appMapView(answer(calls([], { available: false, reason: 'namespace_limited' })), ID)).state).toBe('calls_off: namespace_limited')
  })
})

describe('what was not read is not told as none', () => {
  const about = { cluster: 'c1', namespace: 'shop', kind: 'Deployment', name: 'web', range: '1h' }
  it('tells a call graph that is off as not read, with no count of callers, callees or failing calls', () => {
    const told = toldOf(appMapView(answer(null), ID))
    expect(told).toMatchObject({ state: 'calls_off: off', calls: 'not_read', pods: 0 })
    expect(told).not.toHaveProperty('callers')
    expect(told).not.toHaveProperty('callees')
    expect(told).not.toHaveProperty('failing')
    const layer = appMapLayer('base', about, told)
    expect(layer.summary).toContain('calls not read')
    expect(layer.summary).not.toContain('0 callers')
  })
  it('tells a pod list the grant refused as refused, not as 0 pods', () => {
    const told = toldOf(appMapView(answer(calls([edge(end('a'), web)]), { forbidden: ['Pod'] }), ID))
    expect(told.pods).toBe('refused')
    expect(appMapLayer('base', about, told).summary).toContain('pods not listed')
    expect(appMapLayer('base', about, told).summary).not.toContain('0 pods')
  })
  it('tells a cut answer with the lines read and the lines there are', () => {
    const e = [edge(end('a'), web)]
    const told = toldOf(appMapView(answer(calls(e, { truncated: true, edges_total: 240 })), ID))
    expect(told.calls_cut).toEqual({ shown: 1, total: 240 })
    expect(appMapLayer('base', about, told).summary).toContain('1 of 240 lines')
  })
})

describe('the address', () => {
  it('keeps the app, the cluster and a window other than the default', () => {
    expect(appMapAddress({ namespace: 'shop', kind: 'Deployment', name: 'web' })).toBe('/app-map?namespace=shop&kind=Deployment&name=web')
    expect(appMapAddress({ namespace: 'a b', kind: 'Deployment', name: 'web', cluster: 'c1', range: '6h' })).toBe('/app-map?namespace=a+b&kind=Deployment&name=web&range=6h&cluster=c1')
  })
})

describe('the drawer tab', () => {
  const features = (f: Partial<ClusterFeatures> = {}): ClusterFeatures => ({ prometheus: { enabled: true }, callGraph: { enabled: true }, ...f } as ClusterFeatures)
  const up: PrometheusStatus = { available: true }
  const ctx = (kind: string, over: { features?: ClusterFeatures; held?: string[]; namespace?: string } = {}): DrawerTabContext => {
    const held = new Set(over.held ?? ['resource.dashboard.read', 'resource.objects.read'])
    const can = (p: string) => held.has(p)
    const obs = obsSourcesOf({ cluster: 'c1', features: 'features' in over ? over.features : features(), prometheus: up, permissionsReady: true, can })
    return { kind, namespace: 'namespace' in over ? over.namespace : 'shop', obs, can }
  }
  it('is for a Deployment, StatefulSet or DaemonSet where the call graph is read, with both keys', () => {
    for (const k of ['Deployment', 'StatefulSet', 'DaemonSet']) expect(appMapShown(ctx(k))).toBe(true)
    for (const k of ['Pod', 'Job', 'Node']) expect(appMapShown(ctx(k))).toBe(false)
    expect(appMapShown(ctx('Deployment', { namespace: undefined }))).toBe(false)
    expect(appMapShown(ctx('Deployment', { held: ['resource.dashboard.read'] }))).toBe(false)
    expect(appMapShown(ctx('Deployment', { held: ['resource.objects.read'] }))).toBe(false)
  })
  it('never on a guess: no features, or the call graph off', () => {
    expect(appMapShown(ctx('Deployment', { features: undefined }))).toBe(false)
    expect(appMapShown(ctx('Deployment', { features: features({ callGraph: { enabled: false } } as Partial<ClusterFeatures>) }))).toBe(false)
  })
})
