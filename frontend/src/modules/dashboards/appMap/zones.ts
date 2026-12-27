import { peerKey, type Conn, type ConnEnd, type ConnSet } from './connections'

// DM1: the app's connections drawn by zone, node and pod. The zone of a Hubble end comes from its node's label
// topology.kubernetes.io/zone (the nodes the person may read); NFM names the zone itself. A connection whose two zones are not
// both known is neither said to cross nor to stay: it is counted apart.

export const ZONE_LABEL = 'topology.kubernetes.io/zone'
export const MAX_NODES = 12
export const MAX_PODS = 10
export const OUTSIDE = 'Outside the cluster'
export const CLUSTER_PART = 'Node or control plane'
export const NOT_KNOWN = 'Not known'

/** The names of the zone boxes that hold no pod of an app: past the cluster (a world address), a node or the control plane, an end the source did not place. */
export interface PlaceLabels { outside: string; cluster: string; unknown: string }

/** The zone of each node name, from the nodes' labels. */
export function zonesOfNodes(nodes: readonly { name?: string; labels?: Record<string, string> | null }[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const n of nodes) {
    const zone = n.labels?.[ZONE_LABEL]
    if (n.name && zone) out.set(n.name, zone)
  }
  return out
}

/** The connections with the zone of each end that names a node the map knows (an end that already has its zone keeps it). */
export function withZones(conns: readonly Conn[], zones: ReadonlyMap<string, string> | null): Conn[] {
  if (!zones) return [...conns]
  const fill = (e: ConnEnd): ConnEnd => (e.az || !e.node ? e : { ...e, az: zones.get(e.node) ?? '' })
  return conns.map((c) => ({ ...c, own: fill(c.own), peer: fill(c.peer) }))
}

/** true: the two ends are in different zones, false: the same zone, null: a zone is not known (or the peer is outside the cluster). A peer whose name is not known counts when its zone is, and a Network Flow Monitor row by its category. */
export function crossed(c: Conn): boolean | null {
  if (c.peer.where === 'outside') return null
  if (c.crossZones !== undefined) return c.crossZones
  if (!c.own.az || !c.peer.az) return null
  return c.own.az !== c.peer.az
}

export interface ZoneStats {
  // what the sentence counts: connections (Hubble) or bytes (NFM)
  unit: 'connections' | 'bytes'
  crossed: number
  // crossed + stayed: the ones whose both zones are known
  known: number
  // all of the answer, and the part whose zones are not both known
  total: number
  unknown: number
  // known and not zero: the share that crossed, 0..100
  percent: number | null
}

export function zoneStats(set: ConnSet, conns: readonly Conn[] = set.conns): ZoneStats {
  let cross = 0
  let known = 0
  let total = 0
  for (const c of conns) {
    total += c.weight
    const x = crossed(c)
    if (x === null) continue
    known += c.weight
    if (x) cross += c.weight
  }
  return { unit: set.unit, crossed: cross, known, total, unknown: total - known, percent: known > 0 ? Math.round((cross / known) * 1000) / 10 : null }
}

export interface PodSlot { key: string; label: string; x: number; y: number }
export interface NodeBox { name: string; x: number; y: number; w: number; h: number; pods: PodSlot[]; hiddenPods: number; hiddenY: number }
export interface ZoneBox { name: string; known: boolean; x: number; y: number; w: number; h: number; nodes: NodeBox[]; hiddenNodes: number; hiddenY: number }
// a line folds the connections of one pair of names: 'mixed' when some of them crossed zones and some did not
export type LineCrossed = boolean | 'mixed' | null
export interface Line { key: string; x1: number; y1: number; x2: number; y2: number; crossed: LineCrossed; weight: number; from: string; to: string }
export interface ZonesLayout { width: number; height: number; own: ZoneBox[]; peer: ZoneBox[]; lines: Line[] }

export const COL_W = 250
export const GAP = 170
const ROW = 18
const HEAD = 20
const PAD = 6
const BOX_GAP = 8

interface SideInfo { zone: string; node: string; pod: string; label: string }

const sideOf = (e: ConnEnd, labels: PlaceLabels): SideInfo => (e.where === 'outside'
  ? { zone: labels.outside, node: '', pod: e.label, label: e.label }
  : (e.where === 'cluster' || e.where === 'unknown') && !e.az
    ? { zone: e.where === 'cluster' ? labels.cluster : labels.unknown, node: '', pod: e.label, label: e.label }
    : { zone: e.az, node: e.node, pod: e.pod || e.label, label: e.where === 'unknown' ? `${labels.unknown}: ${e.label}` : e.pod || e.label })
const podKey = (s: SideInfo) => `${s.zone}|${s.node}|${s.pod}`

/** The boxes of one side: zones in name order (unknown last), each its nodes (12 at most, the busiest) with their pods (10 at most). */
function sideBoxes(items: { info: SideInfo; weight: number }[], x: number, startY: number, labels: PlaceLabels): { zones: ZoneBox[]; at: Map<string, { x: number; y: number }> } {
  type PodAgg = { label: string; weight: number }
  const zones = new Map<string, Map<string, Map<string, PodAgg>>>()
  for (const { info, weight } of items) {
    const z = zones.get(info.zone) ?? new Map<string, Map<string, PodAgg>>()
    const n = z.get(info.node) ?? new Map<string, PodAgg>()
    const p = n.get(info.pod) ?? { label: info.label, weight: 0 }
    p.weight += weight
    n.set(info.pod, p)
    z.set(info.node, n)
    zones.set(info.zone, z)
  }
  const tail = new Set([labels.outside, labels.cluster, labels.unknown])
  const names = [...zones.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : tail.has(a) ? (tail.has(b) ? a.localeCompare(b) : 1) : tail.has(b) ? -1 : a.localeCompare(b)))
  const at = new Map<string, { x: number; y: number }>()
  const out: ZoneBox[] = []
  let y = startY
  for (const zname of names) {
    const nodesMap = zones.get(zname) as Map<string, Map<string, PodAgg>>
    const weightOf = (n: Map<string, PodAgg>) => [...n.values()].reduce((a, p) => a + p.weight, 0)
    const ranked = [...nodesMap.entries()].sort((a, b) => weightOf(b[1]) - weightOf(a[1]) || a[0].localeCompare(b[0]))
    const shownNodes = ranked.slice(0, MAX_NODES).sort((a, b) => a[0].localeCompare(b[0]))
    const hiddenNodes = ranked.length - shownNodes.length
    const zoneY = y
    let ny = zoneY + HEAD
    const nodes: NodeBox[] = []
    for (const [nname, pods] of shownNodes) {
      const rankedPods = [...pods.entries()].sort((a, b) => b[1].weight - a[1].weight || a[0].localeCompare(b[0]))
      const shown = rankedPods.slice(0, MAX_PODS)
      const hiddenPods = rankedPods.length - shown.length
      const nodeY = ny
      const slots: PodSlot[] = shown.map(([key, p], i) => ({ key, label: p.label, x: x + PAD * 2, y: nodeY + HEAD + i * ROW }))
      const h = HEAD + slots.length * ROW + (hiddenPods > 0 ? ROW : 0) + PAD
      for (const s of slots) at.set(`${zname}|${nname}|${s.key}`, { x: s.x, y: s.y + ROW / 2 })
      for (const [key] of rankedPods.slice(MAX_PODS)) at.set(`${zname}|${nname}|${key}`, { x: x + PAD * 2, y: nodeY + HEAD + slots.length * ROW + ROW / 2 })
      nodes.push({ name: nname, x: x + PAD, y: nodeY, w: COL_W - PAD * 2, h, pods: slots, hiddenPods, hiddenY: nodeY + HEAD + slots.length * ROW })
      ny += h + PAD
    }
    // the nodes left out: the pods on them are drawn to this line
    const hiddenY = ny
    for (const [nname, pods] of ranked.slice(MAX_NODES)) for (const key of pods.keys()) at.set(`${zname}|${nname}|${key}`, { x: x + PAD * 2, y: hiddenY + ROW / 2 })
    if (hiddenNodes > 0) ny += ROW
    const h = ny - zoneY + PAD
    out.push({ name: zname, known: zname !== '' && !tail.has(zname), x, y: zoneY, w: COL_W, h, nodes, hiddenNodes, hiddenY })
    y = zoneY + h + BOX_GAP
  }
  return { zones: out, at }
}

/** The picture: the app's pods on the left by zone and node, the peers on the right, a line for each pair that talked (a crossing one marked). */
export function zonesLayout(conns: readonly Conn[], outsideLabel = OUTSIDE, others: Pick<PlaceLabels, 'cluster' | 'unknown'> = { cluster: CLUSTER_PART, unknown: NOT_KNOWN }): ZonesLayout {
  const labels: PlaceLabels = { outside: outsideLabel, ...others }
  const pair = new Map<string, { own: SideInfo; peer: SideInfo; weight: number; crossed: LineCrossed; from: string; to: string }>()
  for (const c of conns) {
    const own = sideOf(c.own, labels)
    const peer = sideOf(c.peer, labels)
    const key = `${podKey(own)}>${podKey(peer)}`
    const held = pair.get(key)
    if (held) {
      held.weight += c.weight
      const x = crossed(c)
      // one that is not known leaves the line unsaid
      if (held.crossed !== x) held.crossed = held.crossed === null || x === null ? null : 'mixed'
    } else pair.set(key, { own, peer, weight: c.weight, crossed: crossed(c), from: c.own.pod || c.own.label, to: peerKey(c.peer) })
  }
  const items = [...pair.values()]
  const left = sideBoxes(items.map((p) => ({ info: p.own, weight: p.weight })), 0, 0, labels)
  const right = sideBoxes(items.map((p) => ({ info: p.peer, weight: p.weight })), COL_W + GAP, 0, labels)
  const lines: Line[] = []
  for (const p of items) {
    const a = left.at.get(podKey(p.own))
    const b = right.at.get(podKey(p.peer))
    if (!a || !b) continue
    lines.push({ key: `${podKey(p.own)}>${podKey(p.peer)}`, x1: COL_W - PAD, y1: a.y, x2: COL_W + GAP + PAD * 2, y2: b.y, crossed: p.crossed, weight: p.weight, from: p.from, to: p.to })
  }
  const bottom = (zs: ZoneBox[]) => zs.reduce((m, z) => Math.max(m, z.y + z.h), 0)
  return { width: COL_W * 2 + GAP, height: Math.max(bottom(left.zones), bottom(right.zones), 40), own: left.zones, peer: right.zones, lines }
}

/** The connections the Zones and nodes tab draws: Hubble's of one direction (NFM does not say one), with their zones, and the sentence's counts. */
export function zonesView(set: ConnSet | null, zones: ReadonlyMap<string, string> | null, dir: 'out' | 'in'): { conns: Conn[]; stats: ZoneStats | null } {
  if (!set) return { conns: [], stats: null }
  const conns = withZones(set.source === 'hubble' ? set.conns.filter((c) => c.dir === dir) : set.conns, zones)
  return { conns, stats: zoneStats(set, conns) }
}
