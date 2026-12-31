// The Infra Map's objects and the links between them, from the five reads. No React, no three.
import { truncateText } from '@/pages/admin/registerCodeFlow'
import type { HTTPRouteInfo, IngressInfo, PodMap, ServiceInfo } from '@/services/api/types'
import { nodeCordoned, nodeReadiness } from '@/utils/nodeStatus'

export type MapState = 'ok' | 'warn' | 'error' | 'unknown'

const RANK: Record<MapState, number> = { ok: 0, unknown: 1, warn: 2, error: 3 }

/** The worst of states; none is unknown, never ok. */
export function worstState(states: MapState[]): MapState {
  if (states.length === 0) return 'unknown'
  return states.reduce((worst, s) => (RANK[s] > RANK[worst] ? s : worst))
}

export const ZONE_LABEL = 'topology.kubernetes.io/zone'

/** Over one of these the map is not drawn at all (pods: the server says so). */
export const MAP_LIMITS = { nodes: 300, services: 1000, entries: 300 }

export type LayerRead<T> = { items: T[] } | { failed: 'forbidden' | 'error' }

export interface MapNodeRow {
  name: string
  status?: string | null
  labels?: Record<string, string> | null
}

export interface InfraMapReads {
  pods: PodMap
  nodes: LayerRead<MapNodeRow>
  services: LayerRead<ServiceInfo>
  ingresses: LayerRead<IngressInfo>
  routes: LayerRead<HTTPRouteInfo>
  /** the chosen namespace, "" = every namespace */
  namespace: string
  /** the caller reads every namespace of the cluster */
  clusterWide: boolean
}

export interface MapPod {
  id: string
  namespace: string
  name: string
  /** "" = not scheduled */
  node: string
  owner: { kind: string; name: string } | null
  state: MapState
  reason: string
  restarts: number
  /** Succeeded or Failed: no Service sends to it */
  ended: boolean
  /** places in services */
  services: number[]
}

export interface MapNode {
  id: string
  name: string
  /** "" = no zone label, or the node was not read */
  zone: string
  state: MapState
  /** the node's STATUS, "" when the node was not read */
  status: string
  /** places in pods */
  pods: number[]
}

export interface MapService {
  id: string
  namespace: string
  name: string
  state: MapState
  /** why the state is not its pods' */
  why: 'externalName' | 'noSelector' | 'noPods' | 'podsNotRead' | null
  pods: number[]
  entries: number[]
}

/** An Ingress or an HTTPRoute. */
export interface MapEntry {
  id: string
  kind: 'Ingress' | 'HTTPRoute'
  namespace: string
  name: string
  hosts: string[]
  state: MapState
  services: number[]
  /** backends with no Service in a read that covers their namespace */
  missing: string[]
  /** backends with no Service in a read that may not cover them */
  unseen: string[]
}

export interface InfraMapModel {
  pods: MapPod[]
  nodes: MapNode[]
  services: MapService[]
  entries: MapEntry[]
}

export function selectionId(kind: 'Pod' | 'Node' | 'Service' | 'Ingress' | 'HTTPRoute', namespace: string, name: string): string {
  return `${kind}/${namespace}/${name}`
}

const POD_STATES: MapState[] = ['ok', 'warn', 'error']

const itemsOf = <T>(read: LayerRead<T>): T[] => ('items' in read ? read.items : [])

const byPlace = (a: { namespace: string; name: string }, b: { namespace: string; name: string }) =>
  a.namespace === b.namespace ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.namespace < b.namespace ? -1 : 1

export function buildInfraMap(reads: InfraMapReads): InfraMapModel {
  const { pods: map } = reads

  const pods: MapPod[] = map.pods.map(([name, ns, node, owner, , health, reason, restarts, ended]) => ({
    id: selectionId('Pod', map.namespaces[ns], name),
    namespace: map.namespaces[ns],
    name,
    node: map.nodes[node],
    owner: owner < 0 ? null : map.owners[owner],
    state: POD_STATES[health],
    reason: map.reasons[reason],
    restarts,
    ended: ended === 1,
    services: [],
  }))

  // A selector is compared once per label set of its namespace, not once per pod.
  const labelSets = new Map<string, Map<number, number[]>>()
  map.pods.forEach((row, i) => {
    const set = row[4]
    if (set < 0 || pods[i].ended) return
    const namespace = pods[i].namespace
    let sets = labelSets.get(namespace)
    if (!sets) labelSets.set(namespace, (sets = new Map()))
    const members = sets.get(set)
    if (members) members.push(i)
    else sets.set(set, [i])
  })

  const services: MapService[] = [...itemsOf(reads.services)].sort(byPlace).map((svc, s) => {
    // an ExternalName Service sends elsewhere, whatever selector it kept
    const external = svc.type === 'ExternalName'
    const selector = external ? [] : Object.entries(svc.selector ?? {})
    const matched: number[] = []
    // An empty selector selects no pod, not every pod.
    if (selector.length > 0) {
      for (const [set, members] of labelSets.get(svc.namespace) ?? []) {
        const labels = map.labels[set]
        if (selector.every(([k, v]) => Object.hasOwn(labels, k) && labels[k] === v)) for (const i of members) matched.push(i)
      }
    }
    matched.sort((a, b) => a - b)
    for (const i of matched) pods[i].services.push(s)
    // No pod found where the pods were not read says nothing about the Service.
    const read = !map.read_namespaces || map.read_namespaces.includes(svc.namespace)
    const why = external ? 'externalName' : selector.length === 0 ? 'noSelector' : matched.length > 0 ? null : read ? 'noPods' : 'podsNotRead'
    return {
      id: selectionId('Service', svc.namespace, svc.name),
      namespace: svc.namespace,
      name: svc.name,
      state: why === 'noPods' ? 'warn' : worstState(matched.map((i) => pods[i].state)),
      why,
      pods: matched,
      entries: [],
    }
  })

  const serviceAt = new Map(services.map((s, i) => [`${s.namespace}/${s.name}`, i]))
  // A grant of several namespaces gets the lists of those the cluster allows, silently without the others.
  const covers = (namespace: string) =>
    'items' in reads.services && (reads.namespace ? namespace === reads.namespace : reads.clusterWide)

  const entry = (kind: MapEntry['kind'], namespace: string, name: string, hosts: string[], backends: Array<[string, string]>): MapEntry => {
    const found = new Set<number>()
    const missing = new Set<string>()
    const unseen = new Set<string>()
    for (const [ns, service] of backends) {
      const at = serviceAt.get(`${ns}/${service}`)
      if (at !== undefined) found.add(at)
      else (covers(ns) ? missing : unseen).add(`${ns}/${service}`)
    }
    const states = [...found].map((s) => services[s].state)
    if (missing.size > 0) states.push('warn')
    if (unseen.size > 0) states.push('unknown')
    return {
      id: selectionId(kind, namespace, name),
      kind,
      namespace,
      name,
      hosts,
      state: worstState(states),
      services: [...found].sort((a, b) => a - b),
      missing: [...missing],
      unseen: [...unseen],
    }
  }

  const entries: MapEntry[] = [
    ...[...itemsOf(reads.ingresses)].sort(byPlace).map((ing) => {
      const names = [...(ing.backends ?? []), ing.default_backend?.service_name].filter((n): n is string => !!n)
      return entry('Ingress', ing.namespace, ing.name, ing.hosts ?? [], names.map((n) => [ing.namespace, n]))
    }),
    ...[...itemsOf(reads.routes)].sort(byPlace).map((route) => {
      const backends: Array<[string, string]> = []
      for (const rule of route.rules ?? []) {
        for (const ref of rule.backendRefs ?? []) {
          if ((ref.kind ?? 'Service') !== 'Service' || ref.group || !ref.name) continue
          backends.push([ref.namespace || route.namespace, ref.name])
        }
      }
      return entry('HTTPRoute', route.namespace, route.name, route.hostnames ?? [], backends)
    }),
  ]
  entries.forEach((e, i) => {
    for (const s of e.services) services[s].entries.push(i)
  })

  const onNode = new Map<string, number[]>()
  pods.forEach((p, i) => {
    if (!p.node) return
    const list = onNode.get(p.node)
    if (list) list.push(i)
    else onNode.set(p.node, [i])
  })
  const read = new Map(itemsOf(reads.nodes).map((n) => [n.name, n]))
  // With a namespace chosen only the nodes its pods are on are drawn.
  const names = new Set([...(reads.namespace ? [] : read.keys()), ...onNode.keys()])
  const nodes: MapNode[] = [...names].sort().map((name) => {
    const node = read.get(name)
    const status = node?.status ?? ''
    const state: MapState = !node
      ? 'unknown'
      : nodeReadiness(status) !== 'Ready'
        ? 'error'
        : nodeCordoned(status)
          ? 'warn'
          : 'ok'
    return { id: selectionId('Node', '', name), name, zone: node?.labels?.[ZONE_LABEL] ?? '', state, status, pods: onNode.get(name) ?? [] }
  })

  return { pods, nodes, services, entries }
}

export interface MapProblem {
  kind: 'Node' | 'Pod' | 'Service' | 'Ingress' | 'HTTPRoute'
  name: string
  /** "" for a node */
  namespace: string
  state: 'error' | 'warn'
  reason: string
}

const inTrouble = <T extends { state: MapState }>(o: T): o is T & { state: 'error' | 'warn' } => o.state === 'error' || o.state === 'warn'

// eight rows of this length and the longest names stay within a layer of the chat's context
const MOST_NAMED = 3
const REASON_MAX = 500

/** What the map counts as errors and warnings, named, errors first: each with why, in what the reads say. */
export function mapProblems(model: InfraMapModel): MapProblem[] {
  // an entry in error is so by a Service behind it: a backend that is not there only warns, and is said after
  const behind = (e: MapEntry, state: 'error' | 'warn') => {
    const more = e.missing.length > MOST_NAMED ? ` and ${e.missing.length - MOST_NAMED} more` : ''
    const missing = e.missing.length > 0 ? `backend not found: ${e.missing.slice(0, MOST_NAMED).join(', ')}${more}` : ''
    if (state === 'warn') return missing || 'a Service behind it is in warning'
    return ['a Service behind it is in error', missing].filter(Boolean).join('; ')
  }
  const found: MapProblem[] = [
    ...model.nodes.filter(inTrouble).map((n) => ({ kind: 'Node' as const, name: n.name, namespace: '', state: n.state, reason: n.status })),
    ...model.pods.filter(inTrouble).map((p) => ({ kind: 'Pod' as const, name: p.name, namespace: p.namespace, state: p.state, reason: p.reason })),
    ...model.services.filter(inTrouble).map((s) => ({
      kind: 'Service' as const, name: s.name, namespace: s.namespace, state: s.state,
      reason: s.why === 'noPods' ? 'no pod matches its selector' : `a pod it selects is in ${s.state === 'warn' ? 'warning' : 'error'}`,
    })),
    ...model.entries.filter(inTrouble).map((e) => ({ kind: e.kind, name: e.name, namespace: e.namespace, state: e.state, reason: behind(e, e.state) })),
  ]
  return found
    .map((p) => ({ ...p, reason: truncateText(p.reason, REASON_MAX) }))
    .sort((a, b) => Number(b.state === 'error') - Number(a.state === 'error'))
}

const LAYER_NAMES = { nodes: 'Nodes', services: 'Services', ingresses: 'Ingresses', routes: 'HTTPRoutes' } as const

/** The layers refused or failed: what the map counts leaves them out, so it is not read as none. */
export function unreadLayers(reads: InfraMapReads): string[] {
  return (Object.keys(LAYER_NAMES) as (keyof typeof LAYER_NAMES)[]).filter((layer) => 'failed' in reads[layer]).map((layer) => LAYER_NAMES[layer])
}

export interface MapOverLimit {
  what: 'pods' | 'nodes' | 'services' | 'entries'
  count: number
  limit: number
}

/** What is too many to draw; with any, the map is not drawn. */
export function mapOverLimits(pods: PodMap, model: InfraMapModel): MapOverLimit[] {
  const over: MapOverLimit[] = pods.over ? [{ what: 'pods', count: pods.total, limit: pods.limit }] : []
  for (const what of ['nodes', 'services', 'entries'] as const) {
    if (model[what].length > MAP_LIMITS[what]) over.push({ what, count: model[what].length, limit: MAP_LIMITS[what] })
  }
  return over
}
