// The node graph's layout from the calls of one namespace (consoleReads.CallsAnswer): a box a workload, service or outside
// end, a line a call, drawn left to right in layers from the ends that call and are not called. No value is made here:
// every number is the server's, and the graph holds at most the server's GRAPH_EDGES_MAX edges.

import type { CallEdge, CallEnd, CallsAnswer } from './consoleReads'
import { GRAPH_EDGES_MAX, GRAPH_FAIL_CRIT_DEFAULT, GRAPH_LATENCY_CRIT_DEFAULT, type SelfShown } from './listKinds'
import { readState } from './selfState'
import { errorsOf, expectedFor, type Expected } from './slo'

export const NODE_W = 150
export const NODE_H = 36
export const GAP_X = 70
export const GAP_Y = 16
// layers past this fold into the last one, so a long chain stays a drawable width
export const MAX_LAYERS = 6
// the room between the connected boxes and the ones drawn apart under them
export const LOOSE_GAP = 40

export type Health = 'ok' | 'warn' | 'error'

export interface GraphNode {
  id: string
  label: string
  // the end's kind, or what stands outside the pods
  sub: string
  health: Health
  layer: number
  x: number
  y: number
  // the labels a menu of the box reads its console chips from (namespace, and service, pod or node by the kind)
  labels: Record<string, string>
  // a box with no call to any other box (only a call to itself): drawn apart, under the rest
  loose: boolean
  // set when another box has the same name in another Namespace: this box's Namespace, '' where none was named
  apart?: string
}

export interface GraphEdge {
  key: string
  from: string
  to: string
  requests: number
  errors: number | null
  ratio: number | null
  p90Ms: number | null
  // a theme token: crit past 5% of calls failed, warn for any failed call, else neutral
  token: 'state-crit' | 'state-warn' | 'neutral'
  failing: boolean
  width: number
  // the packets the network dropped
  dropped?: number
  // the failed calls were not read (the route said null), and how many of them were on a grouped line
  unread?: boolean
  errorsAtLeast?: number
}

/** Whether the failed calls of a line were not read: the route says null for that, and leaves the field out for none. */
export const failuresUnread = (e: CallEdge): boolean => e.errors === null && !e.codes

export interface GraphLayout {
  nodes: GraphNode[]
  edges: GraphEdge[]
  width: number
  height: number
  // edges the answer has beyond the ones drawn (the server's cut, or errorsOnly)
  left: number
  // boxes the maxNodes limit left out, which a click on the hidden mark brings back
  hiddenNodes: number
  // the lines of the answer whose failed calls were not read, drawn or not
  unread: number
}

export function endId(e: CallEnd): string {
  if (e.id) return e.id
  if (e.outside) return `outside:${e.outside}`
  if (e.service && !e.name) return e.namespace ? `service:${e.namespace}/${e.service}` : `service:${e.service}`
  return `${e.namespace ?? ''}/${e.kind ?? ''}/${e.name ?? ''}`
}

const endLabel = (e: CallEnd): string => e.name || e.service || e.outside || endId(e)

/** The labels a box's menu reads: its namespace, and the service, pod or node its kind and name say (an outside end has none). */
export function endLabels(e: CallEnd): Record<string, string> {
  const out: Record<string, string> = {}
  if (e.outside) return out
  if (e.namespace) out.namespace = e.namespace
  const kind = (e.kind ?? '').toLowerCase()
  if (e.service) out.service = e.service
  else if (e.name && kind === 'service') out.service = e.name
  if (e.name && kind === 'pod') out.pod = e.name
  if (e.name && kind === 'node') out.node = e.name
  return out
}
/** An end of which only the Namespace is told: a peer outside the reader's grant, or a pod the source did not name. */
export const onlyNamespace = (e: CallEnd): boolean => !e.name && !e.service && !e.outside && !e.kind && !!e.namespace
const endSub = (e: CallEnd): string => (e.outside ? 'outside' : e.kind || (e.service ? 'service' : onlyNamespace(e) ? 'namespace' : ''))

export interface GraphOpts {
  errorsOnly: boolean
  colourBy?: 'failure' | 'latency'
  failCritPercent?: number
  latencyCritMs?: number
  unit?: 'workload' | 'service' | 'namespace'
  maxNodes?: number
  // layers past this fold into the last one; MAX_LAYERS where none is given
  maxLayers?: number
  // the codes a target is expected to answer with (slo.ts), which are not failures
  expected?: Expected
}

/**
 * The failed calls of an edge and their share: counted by code with slo.ts's errorsOf (the rule the SLO panel counts by) when the
 * edge has its calls by code, else the source's own numbers.
 */
export function edgeFailure(e: CallEdge, expected: readonly string[] = []): { errors: number | null; ratio: number | null } {
  if (!e.codes) return { errors: e.errors ?? null, ratio: typeof e.error_ratio === 'number' ? e.error_ratio : null }
  const all = Object.values(e.codes).reduce((a, n) => a + (Number.isFinite(n) && n > 0 ? n : 0), 0)
  const errors = errorsOf(e.codes, expected)
  return { errors, ratio: all > 0 ? errors / all : null }
}

/**
 * The edge's colour and weight from its own counts. A line is critical from `failCritPercent` of calls failed (or, when it
 * is coloured by latency, from `latencyCritMs` of p90) and warns for any failed call (latency: from half of that), else neutral.
 */
export function edgeLook(e: CallEdge, o: Pick<GraphOpts, 'colourBy' | 'failCritPercent' | 'latencyCritMs' | 'expected'> = {}): Pick<GraphEdge, 'token' | 'failing' | 'width'> {
  const f = edgeFailure(e, expectedFor(o.expected ?? {}, endLabel(e.to)))
  const requests = Math.max(0, e.requests ?? e.connections ?? 0)
  // a line whose failures are partly unread is at least as bad as the ones read make it
  const least = e.errors_at_least ?? 0
  const ratio = f.ratio ?? (requests > 0 ? least / requests : 0)
  // a connection the network drops has failed, as the server counts it
  const failing = ratio > 0 || (f.errors ?? 0) > 0 || least > 0 || (e.dropped ?? 0) > 0
  const width = Math.round((1 + Math.min(3, Math.log10(requests + 1))) * 2) / 2
  if (o.colourBy === 'latency') {
    const crit = o.latencyCritMs ?? GRAPH_LATENCY_CRIT_DEFAULT
    const p90 = typeof e.p90_ms === 'number' ? e.p90_ms : 0
    return { token: p90 >= crit ? 'state-crit' : p90 >= crit / 2 ? 'state-warn' : 'neutral', failing, width }
  }
  // in percent with a hair of room, so that 11 of 1000 calls is critical at a limit of 1.1% (0.011 * 100 is 1.0999…)
  const crit = (o.failCritPercent ?? GRAPH_FAIL_CRIT_DEFAULT) - 1e-9
  return { token: ratio * 100 >= crit ? 'state-crit' : failing ? 'state-warn' : 'neutral', failing, width }
}

const unitEnd = (e: CallEnd, unit: 'service' | 'namespace'): CallEnd => {
  if (e.outside || (!e.name && !e.service)) return e
  const ns = e.namespace ?? ''
  if (unit === 'namespace') return ns ? { id: `ns:${ns}`, namespace: ns, kind: 'namespace', name: ns } : e
  const name = e.name || e.service || ''
  return { id: `svc:${ns}/${name}`, namespace: ns, kind: 'service', name }
}

/**
 * The calls with their ends taken as one unit (a service whatever the kind of its workload, or a namespace): the calls
 * between the same two units are one line whose requests and failed calls are summed, so its failure rate is the failed
 * calls over all its calls (a rate weighted by requests, never the mean of rates) and its p90 is the highest of them (a
 * p90 is not averaged). Where the failed calls of any of them were not read (errors null), the line's count and rate are
 * not known. A call inside one unit is left out. Workload keeps the calls as the route gave them.
 */
export function regroup(edges: CallEdge[], unit: 'workload' | 'service' | 'namespace'): CallEdge[] {
  if (unit === 'workload') return edges
  const merged = new Map<string, { edge: CallEdge; requests: number; errors: number; known: boolean; unread: boolean; coded: boolean; codes?: Record<string, number> }>()
  for (const e of edges) {
    const from = unitEnd(e.from, unit)
    const to = unitEnd(e.to, unit)
    const a = endId(from)
    const b = endId(to)
    if (a === b) continue
    const key = `${a}\u0000${b}`
    const requests = Math.max(0, e.requests ?? 0)
    const errors = typeof e.errors === 'number' ? e.errors : typeof e.error_ratio === 'number' ? e.error_ratio * requests : undefined
    const m = merged.get(key) ?? { edge: { from, to, sources: [], p90_ms: undefined }, requests: 0, errors: 0, known: false, unread: false, coded: true }
    m.requests += requests
    if (errors !== undefined) { m.errors += errors; m.known = true }
    // null is the route's "not read"; a call with no failures leaves the field out
    else if (e.errors === null && !e.codes) m.unread = true
    if (!e.codes) m.coded = false
    if (e.codes) {
      m.codes = m.codes ?? {}
      for (const [c, k] of Object.entries(e.codes)) m.codes[c] = (m.codes[c] ?? 0) + k
    }
    if (typeof e.p90_ms === 'number') m.edge.p90_ms = Math.max(m.edge.p90_ms ?? 0, e.p90_ms)
    if (e.connections) m.edge.connections = (m.edge.connections ?? 0) + e.connections
    if (e.dropped) m.edge.dropped = (m.edge.dropped ?? 0) + e.dropped
    m.edge.sources = [...new Set([...m.edge.sources, ...e.sources])]
    merged.set(key, m)
  }
  return [...merged.values()].map((m) => ({
    ...m.edge,
    requests: m.requests,
    // null only where a count was not read: calls that all leave the field out had no failures, and the line leaves it out too
    ...(m.unread ? { errors: null, error_ratio: null } : m.known ? { errors: Math.round(m.errors), error_ratio: m.requests > 0 ? m.errors / m.requests : null } : {}),
    ...(m.unread && m.errors > 0 ? { errors_at_least: Math.round(m.errors) } : {}),
    // codes counted for only some of the calls would give the rate of those alone
    ...(m.codes && m.coded ? { codes: m.codes } : {}),
  }))
}

/** The edges whose both ends are among the `max` busiest ends (the requests of the calls they take part in), and how many edges that left out. */
export function busiest(edges: CallEdge[], max: number): { kept: CallEdge[]; left: number } {
  const load = new Map<string, number>()
  for (const e of edges) {
    const n = Math.max(0, e.requests ?? e.connections ?? 0) + 1
    for (const id of [endId(e.from), endId(e.to)]) load.set(id, (load.get(id) ?? 0) + n)
  }
  if (load.size <= max) return { kept: edges, left: 0 }
  const top = new Set([...load.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, max).map(([id]) => id))
  const kept = edges.filter((e) => top.has(endId(e.from)) && top.has(endId(e.to)))
  return { kept, left: edges.length - kept.length }
}

/**
 * A box's health: the server's suspect state, except that a box suspected only for failing calls (signal calls_fail alone) is
 * well when every call into it is counted by code and none of them fails under the codes the box is expected to answer with.
 */
function nodeHealth(id: string, end: CallEnd, suspects: Map<string, string | undefined>, signals: Map<string, string[]>, edges: CallEdge[], o: GraphOpts): Health {
  if (!suspects.has(id)) return 'ok'
  const own = expectedFor(o.expected ?? {}, endLabel(end))
  const sig = signals.get(id) ?? []
  if (own.length > 0 && sig.length > 0 && sig.every((s) => s === 'calls_fail')) {
    const into = edges.filter((e) => endId(e.to) === id)
    if (into.length > 0 && into.every((e) => e.codes && !edgeLook(e, o).failing)) return 'ok'
  }
  return suspects.get(id) === 'warn' ? 'warn' : 'error'
}

/** The graph of a calls answer: nodes in layers, the edges, and the picture's size. errorsOnly keeps only the calls that failed. */
export function layoutOf(calls: CallsAnswer, opts: GraphOpts): GraphLayout {
  const look = (e: CallEdge) => edgeLook(e, opts)
  const all = regroup(calls.edges.slice(0, GRAPH_EDGES_MAX), opts.unit ?? 'workload')
  const failing = opts.errorsOnly ? all.filter((e) => look(e).failing) : all
  const { kept, left: unranked } = busiest(failing, opts.maxNodes ?? Infinity)
  const ends = new Map<string, CallEnd>()
  for (const e of kept) {
    ends.set(endId(e.from), e.from)
    ends.set(endId(e.to), e.to)
  }
  const suspects = new Map(calls.suspects.map((s) => [s.id, s.health]))
  const signals = new Map(calls.suspects.map((s) => [s.id, s.signals]))
  const ids = [...ends.keys()].sort()
  // the layer of an end is the longest run of calls into it, tried as many rounds as there are ends so that a cycle ends
  const layer = new Map(ids.map((id) => [id, 0]))
  // the calls are taken in the order of their ends, not the order the answer came in, so that a cycle (cut short by the rounds) lands on the same layers for the same calls
  const inOrder = [...kept].sort((x, y) => {
    const a = `${endId(x.from)}\u0000${endId(x.to)}`
    const b = `${endId(y.from)}\u0000${endId(y.to)}`
    return a < b ? -1 : a > b ? 1 : 0
  })
  for (let round = 0; round < ids.length; round++) {
    let moved = false
    for (const e of inOrder) {
      const a = endId(e.from)
      const b = endId(e.to)
      if (a === b) continue
      const next = Math.min((opts.maxLayers ?? MAX_LAYERS) - 1, (layer.get(a) ?? 0) + 1)
      if (next > (layer.get(b) ?? 0)) {
        layer.set(b, next)
        moved = true
      }
    }
    if (!moved) break
  }
  // an end that no call joins to another end (it only calls itself) is drawn apart, under the connected ones
  const joined = new Set<string>()
  for (const e of kept) {
    const a = endId(e.from)
    const b = endId(e.to)
    if (a !== b) { joined.add(a); joined.add(b) }
  }
  const rowsIn = new Map<number, number>()
  const placed = new Map<string, { x: number; y: number; layer: number }>()
  for (const id of ids) {
    if (!joined.has(id)) continue
    const l = layer.get(id) ?? 0
    const row = rowsIn.get(l) ?? 0
    rowsIn.set(l, row + 1)
    placed.set(id, { x: l * (NODE_W + GAP_X), y: row * (NODE_H + GAP_Y), layer: l })
  }
  const layers = Math.max(1, ...[...placed.values()].map((p) => p.layer + 1))
  const rows = Math.max(1, ...rowsIn.values())
  const mainHeight = placed.size > 0 ? rows * NODE_H + (rows - 1) * GAP_Y : 0
  const looseIds = ids.filter((id) => !joined.has(id))
  const perRow = Math.max(1, layers)
  looseIds.forEach((id, i) => {
    placed.set(id, { x: (i % perRow) * (NODE_W + GAP_X), y: mainHeight + (mainHeight > 0 ? LOOSE_GAP : 0) + Math.floor(i / perRow) * (NODE_H + GAP_Y), layer: 0 })
  })
  const nodes: GraphNode[] = ids.map((id) => {
    const end = ends.get(id) as CallEnd
    const at = placed.get(id) as { x: number; y: number; layer: number }
    const h = nodeHealth(id, end, suspects, signals, kept, opts)
    return { id, label: end.name || end.service || end.outside || end.namespace || '', sub: endSub(end), health: h, layer: at.layer, x: at.x, y: at.y, labels: endLabels(end), loose: !joined.has(id) }
  })
  const apart = sharedNames(nodes.filter((n) => !ends.get(n.id)?.outside).map((n) => ({ name: n.label, namespace: n.labels.namespace ?? '' })))
  for (const n of nodes) if (apart.has(n.label) && !ends.get(n.id)?.outside) n.apart = n.labels.namespace ?? ''
  // a line is named by its two ends, not by its place in the answer, so a pick held across a re-read stays on the same line when the server orders its calls differently; a second call between the same ends adds its sources, then a count
  const taken = new Set<string>()
  const keyOf = (e: CallEdge): string => {
    const pair = `${endId(e.from)}\u0000${endId(e.to)}`
    let key = pair
    if (taken.has(key)) key = `${pair}\u0000${e.sources.join(',')}`
    for (let n = 2; taken.has(key); n++) key = `${pair}\u0000${e.sources.join(',')}#${n}`
    taken.add(key)
    return key
  }
  const edges: GraphEdge[] = kept.map((e) => ({
    key: keyOf(e), from: endId(e.from), to: endId(e.to), requests: e.requests ?? 0, ...ratioOf(e, opts), p90Ms: e.p90_ms ?? null, ...look(e),
    ...(e.dropped ? { dropped: e.dropped } : {}), ...(failuresUnread(e) ? { unread: true } : {}), ...(e.errors_at_least ? { errorsAtLeast: e.errors_at_least } : {}),
  }))
  const looseRows = Math.ceil(looseIds.length / perRow)
  const hiddenNodes = Math.max(0, new Set(failing.flatMap((e) => [endId(e.from), endId(e.to)])).size - ends.size)
  const cols = Math.max(1, joined.size > 0 ? layers : Math.min(perRow, looseIds.length))
  return {
    nodes, edges,
    unread: all.filter(failuresUnread).length,
    width: cols * NODE_W + (cols - 1) * GAP_X,
    height: mainHeight + (looseRows > 0 ? (mainHeight > 0 ? LOOSE_GAP : 0) + looseRows * NODE_H + (looseRows - 1) * GAP_Y : 0),
    hiddenNodes,
    // a unit's lines are the sum of several calls, so the count of what is left is the server's cut and the ranked-out ones
    left: Math.max(0, (opts.unit ?? 'workload') === 'workload' ? calls.edges_total - kept.length : calls.edges_total - Math.min(calls.edges.length, GRAPH_EDGES_MAX) + unranked),
  }
}

/** The names borne in more than one Namespace (none named counts as one of them). */
export function sharedNames(boxes: readonly { name: string; namespace: string }[]): Set<string> {
  const seen = new Map<string, string>()
  const shared = new Set<string>()
  for (const b of boxes) {
    const held = seen.get(b.name)
    if (held === undefined) seen.set(b.name, b.namespace)
    else if (held !== b.namespace) shared.add(b.name)
  }
  return shared
}

/** A box's name where only a name is said: with its Namespace when another box has the same name. */
export const boxName = (n: Pick<GraphNode, 'label' | 'apart'>): string => (n.apart ? `${n.apart}/${n.label}` : n.label)

const ratioOf = (e: CallEdge, o: GraphOpts): { errors: number | null; ratio: number | null } => edgeFailure(e, expectedFor(o.expected ?? {}, endLabel(e.to)))

export type GraphPick = { kind: 'node'; id: string } | { kind: 'edge'; key: string }

/** Whether a box (`kind` node, by id) or a line (`kind` edge, by key) is lit while `active` is held: the held box and its neighbours and the lines of it, or the held line and its two ends. Everything is lit while nothing is held. */
export function relatedTo(layout: Pick<GraphLayout, 'edges'>, active: GraphPick | null, kind: 'node' | 'edge', id: string): boolean {
  if (!active) return true
  if (active.kind === 'node') {
    return kind === 'node'
      ? id === active.id || layout.edges.some((e) => (e.from === active.id && e.to === id) || (e.to === active.id && e.from === id))
      : layout.edges.some((e) => e.key === id && (e.from === active.id || e.to === active.id))
  }
  const edge = layout.edges.find((e) => e.key === active.key)
  return kind === 'edge' ? id === active.key : !!edge && (edge.from === id || edge.to === id)
}

/** The address of the service map screen for a namespace: a link, so a middle click or Ctrl+click opens it in another tab. */
export const serviceMapAddress = (namespace: string, cluster = ''): string => `/service-map?namespace=${encodeURIComponent(namespace)}${cluster ? `&cluster=${encodeURIComponent(cluster)}` : ''}`

export const ZOOM_MIN = 1
export const ZOOM_MAX = 4

/** The scale after a zoom step: 1.5 times larger or smaller, held between whole picture (1) and four times. */
export function zoomStep(scale: number, dir: 'in' | 'out'): number {
  const next = dir === 'in' ? scale * 1.5 : scale / 1.5
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next)) * 100) / 100
}

// Past this many boxes the traffic picture is off (a dash running along each of hundreds of lines is noise and cost).
export const TRAFFIC_MAX_NODES = 40
export const TRAFFIC_PERIOD_FAST_S = 1
export const TRAFFIC_PERIOD_SLOW_S = 4

/** Whether the traffic picture can be drawn: not too many boxes, and some line with calls to show. */
export function trafficAvailable(layout: GraphLayout): boolean {
  return layout.nodes.length <= TRAFFIC_MAX_NODES && layout.edges.some((e) => e.requests > 0)
}

/** The seconds a dash takes along a line: the busiest line fastest (1 s), a line with few calls slowest (4 s), by the log of its requests. */
export function trafficPeriod(requests: number, busiest: number): number {
  if (!(requests > 0) || !(busiest > 0)) return TRAFFIC_PERIOD_SLOW_S
  const share = Math.min(1, Math.log10(requests + 1) / Math.log10(busiest + 1))
  return Math.round((TRAFFIC_PERIOD_SLOW_S - share * (TRAFFIC_PERIOD_SLOW_S - TRAFFIC_PERIOD_FAST_S)) * 100) / 100
}

/** The steps of a replay: one per layer, so a replay shows the calls reaching one layer further at each step. */
export function replaySteps(layout: GraphLayout): number {
  return Math.max(1, ...layout.nodes.map((n) => n.layer + 1))
}

/**
 * What a replay shows at a step (0-based): the boxes of the layers up to it and the lines between two shown boxes. It reads
 * the answer already read, never the cluster; a step past the last shows everything.
 */
export function replayAt(layout: GraphLayout, step: number): { nodes: ReadonlySet<string>; edges: ReadonlySet<string> } {
  const nodes = new Set(layout.nodes.filter((n) => n.layer <= step).map((n) => n.id))
  const edges = new Set(layout.edges.filter((e) => nodes.has(e.from) && nodes.has(e.to)).map((e) => e.key))
  return { nodes, edges }
}

/** The path of an edge: from the right side of its caller to the left side of its callee, a curve; a call back or to the same layer loops under. */
export function edgePath(from: GraphNode, to: GraphNode): string {
  const y1 = from.y + NODE_H / 2
  const y2 = to.y + NODE_H / 2
  if (to.layer > from.layer) {
    const x1 = from.x + NODE_W
    const mid = (x1 + to.x) / 2
    return `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${to.x},${y2}`
  }
  const x1 = from.x + NODE_W / 2
  const x2 = to.x + NODE_W / 2
  const low = Math.max(from.y, to.y) + NODE_H + GAP_Y / 2
  return `M${x1},${from.y + NODE_H} C${x1},${low} ${x2},${low} ${x2},${to.y + NODE_H}`
}

/** The sources of the calls that were not read, each with why: an answer without a line then does not mean "no calls". */
export const unreadSources = (calls: CallsAnswer): CallsAnswer['sources'] => calls.sources.filter((s) => !s.read && s.reason)
/** The same as words for the floating chat: "traces: no_prometheus". */
export const unreadWords = (calls: CallsAnswer): string[] => [...unreadSources(calls).map((s) => `${s.source}: ${s.reason}`), ...(connectionsUnread(calls) ? ['network: no_tcp_metric (connections not read)'] : []), ...(dropsUnread(calls) ? ['network: no_drop_metric (dropped packets not read)'] : [])]
const readWithout = (calls: CallsAnswer, note: string): boolean => calls.sources.some((s) => s.read && !!s.notes?.includes(note))
/** Whether the network source was read without its TCP metric: a call only a connection would show is then not "no call". */
export const connectionsUnread = (calls: CallsAnswer): boolean => readWithout(calls, 'no_tcp_metric')
/** Whether the network source was read without its drop metric: no dropped packet is then not "nothing dropped". */
export const dropsUnread = (calls: CallsAnswer): boolean => readWithout(calls, 'no_drop_metric')

/** Whether calls of same-named services of other namespaces may be counted here: the metric has no namespace dimension, or named none for an end. */
export const mergedByName = (calls: CallsAnswer): boolean => calls.available && calls.edges.length > 0 && (calls.sources.some((s) => s.read && !!s.detail?.includes('_unscoped'))
  || calls.edges.some((e) => !!e.from.matched_by?.endsWith('_unscoped') || !!e.to.matched_by?.endsWith('_unscoped')))

/** What the node graph tells the frame (and so the AI): why it is not drawn (no namespace, call graph off with the reason the route gave) or how many boxes and calls it shows. */
export function graphShown(s: { askable: boolean; namespace: string; calls: CallsAnswer | undefined; layout: GraphLayout | undefined; active: boolean; loading: boolean; error: unknown }): SelfShown {
  if (!s.askable) return { state: 'no_data', reason: s.namespace === '' ? 'no_namespace' : 'namespace_unset' }
  if (s.calls && !s.calls.available) return { state: 'no_data', graph_off: s.calls.reason || 'off' }
  const unread = s.calls && !s.error ? unreadWords(s.calls) : []
  const lines = s.layout?.unread ?? 0
  return { ...(s.calls && !s.error && s.calls.truncated ? { graph_cut: true } : {}), ...(lines > 0 && !s.error ? { graph_lines_unread: lines } : {}), ...readState({ active: s.active, loading: s.loading, error: s.error, items: s.layout ? s.layout.nodes.length : undefined }), ...(s.layout ? { edges: s.layout.edges.length } : {}), ...(unread.length > 0 ? { graph_unread: unread } : {}), ...(s.calls && !s.error && mergedByName(s.calls) ? { graph_merged_by_name: true } : {}) }
}

export type GraphArrangement = 'layered' | 'grid'

/** The calls a box takes part in: what it sends, what it takes in, and how many of those failed (the sum over its lines). */
export function nodeStats(layout: GraphLayout, id: string): { out: number; in: number; failing: number; unread: number; requests: number } {
  let out = 0
  let into = 0
  let failing = 0
  let unread = 0
  let requests = 0
  for (const e of layout.edges) {
    if (e.from === id) out += 1
    if (e.to === id) into += 1
    if ((e.from === id || e.to === id) && e.failing) failing += 1
    // a line not known to have failed, its failed calls not read, is not one of the well ones
    if ((e.from === id || e.to === id) && e.unread && !e.failing) unread += 1
    if (e.from === id || e.to === id) requests += e.requests
  }
  return { out, in: into, failing, unread, requests }
}

/** The most boxes a ranking lists. */
export const RANK_MAX = 100

export interface RankedNode {
  id: string
  label: string
  sub: string
  rank: number
  requests: number
  failing: number
  unread: number
}

/**
 * The boxes in order of need, from the graph already drawn (no read): the most failing lines first, then the most requests, then the
 * name. The rank is the place in that order, 1 for the first, and at most RANK_MAX are listed.
 */
export function rankNodes(layout: Pick<GraphLayout, 'nodes' | 'edges'>, max = RANK_MAX): RankedNode[] {
  const sums = new Map<string, { requests: number; failing: number; unread: number }>(layout.nodes.map((n) => [n.id, { requests: 0, failing: 0, unread: 0 }]))
  for (const e of layout.edges) {
    for (const id of e.from === e.to ? [e.from] : [e.from, e.to]) {
      const s = sums.get(id)
      if (!s) continue
      s.requests += e.requests
      if (e.failing) s.failing += 1
      else if (e.unread) s.unread += 1
    }
  }
  return [...layout.nodes]
    .map((n) => ({ id: n.id, label: boxName(n), sub: n.sub, requests: sums.get(n.id)?.requests ?? 0, failing: sums.get(n.id)?.failing ?? 0, unread: sums.get(n.id)?.unread ?? 0 }))
    .sort((a, b) => b.failing - a.failing || b.requests - a.requests || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
    .slice(0, Math.max(0, Math.min(max, RANK_MAX)))
    .map((n, i) => ({ ...n, rank: i + 1 }))
}

/** Whether a ranking is offered: where finding by name is (a map too big to read at a glance). */
export const rankOffered = (boxes: number): boolean => boxes >= FIND_FROM

/**
 * The same boxes and lines on a grid, the box with the most calls (requests of its lines, then its name) first, left to right and
 * top to bottom, as many to a row as make the picture about as wide as high. Only the places change: a box keeps its layer, so a
 * replay reads as before. A box with no call at all is not apart on a grid.
 */
export function gridOf(layout: GraphLayout): GraphLayout {
  const load = new Map(layout.nodes.map((n) => [n.id, nodeStats(layout, n.id).requests]))
  const order = [...layout.nodes].sort((a, b) => (load.get(b.id) ?? 0) - (load.get(a.id) ?? 0) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
  const n = order.length
  const cols = Math.max(1, Math.ceil(Math.sqrt((n * (NODE_H + GAP_Y)) / (NODE_W + GAP_X))))
  const rows = Math.max(1, Math.ceil(n / cols))
  const place = new Map(order.map((node, i) => [node.id, { x: (i % cols) * (NODE_W + GAP_X), y: Math.floor(i / cols) * (NODE_H + GAP_Y) }]))
  return {
    ...layout,
    nodes: layout.nodes.map((node) => ({ ...node, ...(place.get(node.id) as { x: number; y: number }) })),
    width: Math.min(cols, Math.max(1, n)) * NODE_W + (Math.min(cols, Math.max(1, n)) - 1) * GAP_X,
    height: rows * NODE_H + (rows - 1) * GAP_Y,
  }
}

/** The path of a line on a grid: a straight line between the facing sides of its two boxes (a call to the box itself loops under it). */
export function straightPath(from: GraphNode, to: GraphNode): string {
  if (from.id === to.id) return edgePath(from, to)
  const cx1 = from.x + NODE_W / 2
  const cy1 = from.y + NODE_H / 2
  const cx2 = to.x + NODE_W / 2
  const cy2 = to.y + NODE_H / 2
  const side = (x: number, y: number, ox: number, oy: number): { x: number; y: number } => {
    // where the line from this box's middle to the other's leaves the box's rectangle
    const dx = ox - x
    const dy = oy - y
    const k = Math.min(dx !== 0 ? NODE_W / 2 / Math.abs(dx) : Infinity, dy !== 0 ? NODE_H / 2 / Math.abs(dy) : Infinity, 1)
    return { x: x + dx * k, y: y + dy * k }
  }
  const a = side(cx1, cy1, cx2, cy2)
  const b = side(cx2, cy2, cx1, cy1)
  return `M${a.x},${a.y} L${b.x},${b.y}`
}

/** The words of a search text: lower case, split on blanks, at most 8. */
export const searchWords = (text: string): string[] => text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)

/** The boxes whose name, kind or namespace holds every word of the text, in the order they are drawn (top to bottom, left to right). Nothing is read: it looks at what is drawn. */
export function findNodes(nodes: readonly GraphNode[], text: string): string[] {
  const words = searchWords(text)
  if (words.length === 0) return []
  return nodes
    .filter((n) => {
      const hay = `${n.label} ${n.sub} ${n.labels.namespace ?? ''}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
    .sort((a, b) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((n) => n.id)
}

/** The point of an edge's path (a line or a cubic curve, as edgePath and straightPath write it) at t from 0 to 1. */
export function pathPoint(d: string, t: number): { x: number; y: number } {
  const n = (d.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number)
  if (n.length >= 8) {
    const u = 1 - t
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    return { x: w[0] * n[0] + w[1] * n[2] + w[2] * n[4] + w[3] * n[6], y: w[0] * n[1] + w[1] * n[3] + w[2] * n[5] + w[3] * n[7] }
  }
  return { x: n[0] + (n[2] - n[0]) * t, y: n[1] + (n[3] - n[1]) * t }
}

/** The line of numbers on an edge: requests, the failure share when any call failed, p90. A failing edge starts with "! ". Only what the edge holds. */
export function edgeNumbers(e: Pick<GraphEdge, 'requests' | 'ratio' | 'p90Ms' | 'errors' | 'dropped'> & { failing?: boolean }): string {
  const parts: string[] = []
  if (e.requests > 0) parts.push(e.requests >= 1000 ? `${Math.round(e.requests / 100) / 10}k` : `${Math.round(e.requests * 10) / 10}`)
  const failing = !!e.failing || (e.ratio !== null && e.ratio > 0) || (e.errors !== null && e.errors > 0)
  if (e.ratio !== null && e.ratio > 0) parts.push(`${Math.round(e.ratio * 1000) / 10}%`)
  if (e.p90Ms !== null) parts.push(`p90 ${Math.round(e.p90Ms)}ms`)
  if (e.dropped) parts.push(`drop ${e.dropped}`)
  const text = parts.join(' · ')
  return text === '' ? '' : failing ? `! ${text}` : text
}

// the boxes from which the search box is offered
export const FIND_FROM = 8

/** Whether the search box is drawn: from FIND_FROM boxes, and always while it holds words (a graph that shrank keeps the box that filters it). */
export const findOffered = (boxes: number, text: string): boolean => boxes >= FIND_FROM || text.trim() !== ''

/** The place of the box the search is at: none until Enter moved to one, and none past the matches (a read that left fewer). */
export function findPlace(at: number, count: number): number | null {
  return at >= 0 && at < count ? at + 1 : null
}
export const NUMBER_H = 14
export const NUMBER_CHAR_W = 7
export const NUMBER_PAD = 8
// the places on an edge tried, the middle first then one either side of it
export const NUMBER_SPOTS = [0.5, 0.35, 0.65] as const
// the most edges whose numbers are placed (the call read gives at most 100)
export const NUMBERS_MAX_EDGES = 100

export interface PlacedNumber { key: string; text: string; x: number; y: number; w: number; h: number }

/**
 * Where each edge's numbers go: busiest edge first (ties by key, so the same edges stay on every draw), at the first of
 * three places along the edge where the label overlaps no box and no label already placed; an edge with no such place
 * has no label, counted in `dropped`. Pure of the pointer: the caller computes it once per layout, not per move.
 */
export function placeNumbers(layout: GraphLayout, pathOf: (e: GraphEdge) => string): { placed: PlacedNumber[]; dropped: number } {
  const order = [...layout.edges].sort((a, b) => b.requests - a.requests || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).slice(0, NUMBERS_MAX_EDGES)
  const taken: { x: number; y: number; w: number; h: number }[] = layout.nodes.map((n) => ({ x: n.x, y: n.y, w: NODE_W, h: NODE_H }))
  const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const placed: PlacedNumber[] = []
  let dropped = Math.max(0, layout.edges.length - order.length)
  for (const e of order) {
    const text = edgeNumbers(e)
    if (text === '') continue
    const w = text.length * NUMBER_CHAR_W + NUMBER_PAD
    const d = pathOf(e)
    let spot: PlacedNumber | null = null
    for (const t of NUMBER_SPOTS) {
      const p = pathPoint(d, t)
      const box = { x: p.x - w / 2, y: p.y - NUMBER_H / 2, w, h: NUMBER_H }
      if (!taken.some((o) => hit(box, o))) { spot = { key: e.key, text, ...box }; break }
    }
    if (spot) { placed.push(spot); taken.push(spot) } else dropped += 1
  }
  return { placed, dropped }
}

/** The name the floating chat is told for a picked box or line: at most 80 characters. */
export function pickedName(layout: Pick<GraphLayout, 'nodes' | 'edges'>, p: GraphPick | null): string | undefined {
  if (!p) return undefined
  let name: string | undefined
  const node = (id: string) => layout.nodes.find((n) => n.id === id)
  if (p.kind === 'node') { const n = node(p.id); name = n && boxName(n) }
  else {
    const e = layout.edges.find((x) => x.key === p.key)
    const label = (id: string) => { const n = node(id); return n ? boxName(n) : id }
    name = e ? `${label(e.from)} > ${label(e.to)}` : undefined
  }
  return name === undefined ? undefined : name.slice(0, 80)
}
