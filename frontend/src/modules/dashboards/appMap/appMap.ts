import type { ResourceGraphEdge, ResourceGraphNode } from '@/services/api/types'
import type { TFunction } from 'i18next'
import type { AIContextInput } from '@/hooks/useAIContext'
import type { CallEdge, CallEnd, CallsAnswer } from '../panels/consoleReads'
import { edgeFailure, edgeLook, endId, failuresUnread, mergedByName, onlyNamespace, sharedNames, serviceMapAddress, unreadSources, unreadWords, type GraphEdge } from '../panels/nodeGraph'
import { isAppKind } from './appMapShown'
import { rangeOf, rangeWindow, SERVICE_MAP_RANGES, type ServiceMapRange } from '../serviceMap/serviceMap'

// The App map's own work, from the one read of a namespace's Resource Graph with its calls (appMapRead): the app in the
// middle, who calls it, whom it calls and its pods. The failure rule and the colours are the Service map's (nodeGraph
// edgeFailure and edgeLook); nothing here reads anything.

export { APP_KINDS, isAppKind } from './appMapShown'
/** The most boxes a side and the pod list show before "more". */
export const APP_SIDE_MAX = 10

export { rangeOf, rangeWindow, SERVICE_MAP_RANGES }
export type { ServiceMapRange }

/** The id the Resource Graph and the calls give a workload: <Kind>/<namespace>/<name>. */
export const appId = (kind: string, namespace: string, name: string): string => `${kind}/${namespace}/${name}`

export interface AppAddress { namespace: string; kind: string; name: string; cluster?: string; range?: string }

export function appMapAddress(a: AppAddress): string {
  const q = new URLSearchParams({ namespace: a.namespace, kind: a.kind, name: a.name })
  if (a.range && a.range !== '1h') q.set('range', a.range)
  if (a.cluster) q.set('cluster', a.cluster)
  return `/app-map?${q.toString()}`
}

export { serviceMapAddress }

/** The drawer's address of an object on the page the person is on. */
export const drawerAddress = (kind: string, namespace: string, name: string): string => `?detail=${[kind, namespace, name].filter(Boolean).map(encodeURIComponent).join('/')}`

export interface AppPeer {
  id: string
  label: string
  kind: string
  namespace: string
  // the traffic source named no pod at this end
  unnamed: boolean
  outside: boolean
  requests: number
  errors: number | null
  ratio: number | null
  p90Ms: number | null
  token: GraphEdge['token']
  failing: boolean
  width: number
  // a workload kind with a name: a box that can be put in the middle
  centerable: boolean
  dropped?: number
  unread?: boolean
  errorsAtLeast?: number
  // another box has the same name in another Namespace: say this one's ('' where none was named)
  apart?: string
}

export interface AppSide {
  // every peer, the busiest first
  peers: AppPeer[]
  failing: number
  // call lines of this direction whose end could not be matched to one workload: they may be this app's
  unmatched: number
}

const labelOf = (e: CallEnd): string => e.name || e.service || e.outside || e.namespace || ''

function peerOf(end: CallEnd, edge: CallEdge): AppPeer {
  const look = edgeLook(edge)
  const f = edgeFailure(edge)
  const label = labelOf(end)
  return {
    id: endId(end),
    label,
    kind: end.outside ? 'outside' : end.kind || (end.service ? 'service' : onlyNamespace(end) ? 'namespace' : ''),
    namespace: end.namespace ?? '',
    unnamed: label === '',
    outside: !!end.outside,
    requests: Math.max(0, edge.requests ?? edge.connections ?? 0),
    errors: f.errors,
    ratio: f.ratio,
    p90Ms: typeof edge.p90_ms === 'number' && edge.p90_ms > 0 ? edge.p90_ms : null,
    token: look.token,
    failing: look.failing,
    width: look.width,
    centerable: isAppKind(end.kind) && !!end.name && !!end.namespace,
    ...(edge.dropped ? { dropped: edge.dropped } : {}),
    ...(failuresUnread(edge) ? { unread: true } : {}),
    ...(edge.errors_at_least ? { errorsAtLeast: edge.errors_at_least } : {}),
  }
}

// two edges between the same ends (another source's line): the calls add up and the slower p90 stands. As the graph's
// grouped lines (nodeGraph regroup): a line that leaves its errors out had none, one that says null was not read, so the
// sum is not known and the failures read keep the box failing
function joined(a: CallEdge, b: CallEdge): CallEdge {
  const sides = [a, b].map((e) => ({ e, errors: edgeFailure(e).errors }))
  const unread = sides.some((s) => s.errors === null && s.e.errors === null)
  const counted = sides.some((s) => s.errors !== null)
  const read = sides.reduce((n, s) => n + (s.errors ?? s.e.errors_at_least ?? 0), 0)
  const errors = unread || !counted ? null : read
  const requests = (a.requests ?? a.connections ?? 0) + (b.requests ?? b.connections ?? 0)
  return {
    from: a.from, to: a.to, sources: [...new Set([...a.sources, ...b.sources])], requests,
    // null is kept apart from left out, for the next line joined to this one
    ...(unread ? { errors: null, error_ratio: null } : errors === null ? {} : { errors, error_ratio: requests > 0 ? errors / requests : null }),
    ...(unread && read > 0 ? { errors_at_least: read } : {}),
    p90_ms: Math.max(a.p90_ms ?? 0, b.p90_ms ?? 0) || undefined,
    ...(a.dropped || b.dropped ? { dropped: (a.dropped ?? 0) + (b.dropped ?? 0) } : {}),
  }
}

/**
 * The callers (dir 'in') or the callees (dir 'out') of one workload: a call to or from itself is not a box (it is `selfCalls`),
 * and the busiest comes first.
 */
export function sideOf(edges: readonly CallEdge[], id: string, dir: 'in' | 'out'): AppSide {
  const byPeer = new Map<string, { end: CallEnd; edge: CallEdge }>()
  const namespace = id.split('/')[1]
  let unmatched = 0
  for (const e of edges) {
    const near = dir === 'in' ? e.to : e.from
    const far = dir === 'in' ? e.from : e.to
    if (endId(far) === id) continue
    if (endId(near) !== id) {
      // only an end that cannot be this app is left out: outside, another namespace or a box of another kind of workload
      if (!near.outside && (!near.namespace || near.namespace === namespace) && (!near.kind || near.kind === 'Service')) unmatched += 1
      continue
    }
    const key = endId(far)
    const held = byPeer.get(key)
    byPeer.set(key, { end: far, edge: held ? joined(held.edge, e) : e })
  }
  const peers = [...byPeer.values()].map((p) => peerOf(p.end, p.edge)).sort((a, b) => b.requests - a.requests || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
  return { peers, failing: peers.filter((p) => p.failing).length, unmatched }
}

/** The calls a workload makes to itself, as the answer holds them. */
export function selfCalls(edges: readonly CallEdge[], id: string): number {
  return edges.reduce((n, e) => (endId(e.from) === id && endId(e.to) === id ? n + Math.max(0, e.requests ?? e.connections ?? 0) : n), 0)
}

export interface AppPod { name: string; status: string; health: 'ok' | 'warn' | 'error' | undefined; node: string }

export interface AppGraph {
  // the app's box in the graph; none when the graph does not hold it
  app: { id: string; kind: string; name: string; namespace: string; status: string; health: 'ok' | 'warn' | 'error' | undefined; ready: string } | null
  pods: AppPod[]
  // the pod kind was left out of the graph for this grant, so an empty list is not "no pods"
  podsForbidden: boolean
}

const RANK: Record<string, number> = { error: 0, warn: 1, ok: 2 }

/** The app's box and the pods under it (the owns lines, a Deployment through its ReplicaSets), the ones that need a look first; a folded box of healthy pods gives its members. */
export function appGraphOf(nodes: readonly ResourceGraphNode[], edges: readonly ResourceGraphEdge[], id: string, forbidden: readonly string[] = []): AppGraph {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const root = byId.get(id)
  const podsForbidden = forbidden.includes('Pod')
  if (!root) return { app: null, pods: [], podsForbidden }
  const owns = new Map<string, string[]>()
  for (const e of edges) if (e.type === 'owns') owns.set(e.source, [...(owns.get(e.source) ?? []), e.target])
  const pods: AppPod[] = []
  const seen = new Set<string>([id])
  const walk = (from: string, depth: number) => {
    for (const to of owns.get(from) ?? []) {
      if (seen.has(to)) continue
      seen.add(to)
      const n = byId.get(to)
      if (!n) continue
      if (n.kind === 'Pod') {
        const names = n.group ? n.members ?? [] : [n.name]
        for (const name of names) pods.push({ name, status: n.status, health: n.health, node: n.nodeName ?? '' })
      } else if (depth < 3) walk(to, depth + 1)
    }
  }
  walk(id, 0)
  pods.sort((a, b) => (RANK[a.health ?? ''] ?? 3) - (RANK[b.health ?? ''] ?? 3) || a.name.localeCompare(b.name))
  return { app: { id, kind: root.kind, name: root.name, namespace: root.namespace, status: root.status, health: root.health, ready: root.ready ?? '' }, pods, podsForbidden }
}

/** Why a side has no box, said by what was read: nothing when every source was read, else that some were not (never "no callers"). */
export { unreadSources }

export interface AppMapTold {
  state: string
  store_warnings?: string[]
  merged_by_name?: boolean
  callers?: number
  callees?: number
  failing?: number
  // a number only when the pod list was read; 'refused' when the grant leaves pods out
  pods?: number | 'refused'
  // 'not_read' when the call graph gave no answer: no count of callers, callees or failing calls is told then
  calls?: 'not_read'
  // the answer was cut: how many lines came and how many there are
  calls_cut?: { shown: number; total?: number }
  // boxes whose failed calls were not read (not counted in failing unless some were), and call lines with an end matched to no one workload on a side with no box
  failures_not_read?: number
  unmatched_calls?: number
  unread?: string[]
  // what a person pressed Show connections for, as the screen holds it: counts and the pod held, never a peer's name
  connections?: Record<string, unknown>
}

/** What the screen and the drawer's tab tell the floating chat: counts and the sources not read with their reasons, never a peer's name. */
export function appMapLayer(source: string, about: { cluster: string; namespace: string; kind: string; name: string; range: string }, told: AppMapTold, failure: Record<string, unknown> = {}): AIContextInput {
  const parts = [told.state]
  if (told.calls === 'not_read') parts.push('calls not read')
  else if (told.callers !== undefined) parts.push(`${told.callers} callers, ${told.callees} callees, ${told.failing} failing calls`)
  if (told.calls_cut) parts.push(told.calls_cut.total === undefined ? `calls cut at the limit: ${told.calls_cut.shown} lines read, there may be more` : `calls cut: ${told.calls_cut.shown} of ${told.calls_cut.total} lines read`)
  if (told.failures_not_read) parts.push(`failed calls of ${told.failures_not_read} boxes not read`)
  if (told.unmatched_calls) parts.push(`${told.unmatched_calls} call lines could not be matched to one workload, and may be this app's`)
  if (told.pods === 'refused') parts.push('pods not listed (refused)')
  else if (told.pods !== undefined) parts.push(`${told.pods} pods`)
  if (told.unread?.length) parts.push(`not read: ${told.unread.join('; ')}`)
  return {
    source,
    summary: `App map of ${about.kind} ${about.name} (${about.namespace}) on ${about.cluster}: ${parts.join(' · ')}`,
    data: { screen: 'app-map', ...about, ...told, ...failure },
  }
}

export interface AppMapAnswer {
  // null: the answer holds no calls part (the call graph is off)
  calls: CallsAnswer | null
  nodes: ResourceGraphNode[]
  edges: ResourceGraphEdge[]
  forbidden: string[]
}

export interface AppMapView {
  graph: AppGraph
  callers: AppSide
  callees: AppSide
  self: number
  // the calls part, off when the answer held none
  calls: CallsAnswer
  unread: CallsAnswer['sources']
}

const OFF: CallsAnswer = { available: false, reason: 'off', sources: [], paths: [], suspects: [], edges: [], edges_total: 0 }

/** One app of the answer: its box and pods, the two sides of its calls and the sources that were not read. */
export function appMapView(a: AppMapAnswer, id: string): AppMapView {
  const calls = a.calls ?? OFF
  const edges = calls.available ? calls.edges : []
  const callers = sideOf(edges, id, 'in')
  const callees = sideOf(edges, id, 'out')
  const boxes = [...callers.peers, ...callees.peers].filter((p) => p.kind !== 'outside')
  const shared = sharedNames(boxes.map((p) => ({ name: p.label, namespace: p.namespace })))
  for (const p of boxes) if (shared.has(p.label)) p.apart = p.namespace
  return { graph: appGraphOf(a.nodes, a.edges, id, a.forbidden), callers, callees, self: selfCalls(edges, id), calls, unread: unreadSources(calls) }
}

/** The state a screen tells the chat for an app's view: counts, and what was not read. */
export function toldOf(v: AppMapView): AppMapTold {
  const unread = unreadWords(v.calls)
  if (!v.graph.app) return { state: 'not_in_graph', ...(unread.length ? { unread } : {}) }
  // what was not read is not counted as none: no pod count when the list was refused, no call counts when the graph is off
  const pods = v.graph.podsForbidden && v.graph.pods.length === 0 ? { pods: 'refused' as const } : { pods: v.graph.pods.length }
  const rest = { ...pods, ...(unread.length ? { unread } : {}), ...(v.calls.warnings?.length ? { store_warnings: v.calls.warnings } : {}) }
  if (!v.calls.available) return { state: `calls_off: ${v.calls.reason || 'off'}`, calls: 'not_read', ...rest }
  const merged = mergedByName(v.calls) ? { merged_by_name: true } : {}
  const cut = v.calls.truncated ? { calls_cut: { shown: v.calls.edges.length, ...(v.calls.edges_total > v.calls.edges.length ? { total: v.calls.edges_total } : {}) } } : {}
  const notRead = [...v.callers.peers, ...v.callees.peers].filter((p) => p.unread).length
  const unmatched = (v.callers.peers.length === 0 ? v.callers.unmatched : 0) + (v.callees.peers.length === 0 ? v.callees.unmatched : 0)
  const doubts = { ...(notRead > 0 ? { failures_not_read: notRead } : {}), ...(unmatched > 0 ? { unmatched_calls: unmatched } : {}) }
  return { state: 'shown', callers: v.callers.peers.length, callees: v.callees.peers.length, failing: v.callers.failing + v.callees.failing, ...cut, ...doubts, ...merged, ...rest }
}

/** A box's numbers in words: the requests, the failed share (the failure itself in words, not only colour) and the p90. */
export function peerText(t: TFunction, p: Pick<AppPeer, 'kind' | 'requests' | 'ratio' | 'p90Ms' | 'failing' | 'dropped' | 'unread' | 'errorsAtLeast' | 'apart'>): string {
  const parts: string[] = []
  if (p.kind) parts.push(p.kind)
  if (p.apart !== undefined) parts.push(p.apart ? t('dashboards.lists.graph.tip.namespace', { namespace: p.apart }) : t('dashboards.lists.graph.namespaceUnknown'))
  if (p.requests > 0) parts.push(t('dashboards.lists.graph.edgeRequests', { count: p.requests }))
  if (p.ratio !== null) parts.push(t('dashboards.lists.graph.edgeFailed', { percent: Math.round(p.ratio * 1000) / 10 }))
  else if (p.failing && (!p.dropped || p.errorsAtLeast)) parts.push(t('dashboards.lists.graph.edgeFailedSome'))
  else if (p.unread) parts.push(t('dashboards.lists.graph.edgeUnread'))
  if (p.dropped) parts.push(t('dashboards.lists.graph.edgeDropped', { count: p.dropped }))
  if (p.p90Ms !== null) parts.push(t('dashboards.lists.graph.edgeP90', { ms: Math.round(p.p90Ms) }))
  return parts.join(', ')
}
