import type { NetflowEnd, NetflowGroup, NetflowResult, NfmEnd, NfmResult } from '@/services/api/types'
import { flowEndLabel, flowIsSelf, nfmIsSelf, nfmPeerLabel } from '@/utils/netEnds'
import { appId } from './appMap'

// The connections an app's pods had, from the cluster's Hubble Relay (the recent connections the server folded) or from EKS
// Network Flow Monitor (the top rows by bytes), as one shape the App map draws: A2's cross highlight and DM1's zones and nodes.
// Calico's Whisker names a pod set, not a pod, so it gives none. Hubble's replies are folded into the connection they answer by
// the server (the group's source is the one that began it), and nothing here reads a reply's direction.

export type ConnSource = 'hubble' | 'nfm'

// Hubble's end with the node the server put on it for ?nodes=1 (a peer outside the reader's namespaces has none)
export type FlowEnd = NetflowEnd & { identity?: number; service_address?: boolean }
export type FlowGroup = Omit<NetflowGroup, 'source' | 'destination'> & { source: FlowEnd; destination: FlowEnd }
export type FlowAnswer = Omit<NetflowResult, 'groups'> & { groups: FlowGroup[] }

export interface ConnEnd {
  namespace: string
  pod: string
  // <Kind>/<namespace>/<name> of the workload, as the App map's boxes are named; '' when the end names none
  workload: string
  label: string
  ip: string
  // the node it ran on (Hubble: the server's, NFM: the instance), '' when not known
  node: string
  // the zone: NFM names it, Hubble's is added from the nodes' labels (withZones)
  az: string
  // an address that is no pod of the cluster and is a world address (a world identity or a CIDR one)
  outside: boolean
  // pod: a pod or a namespace of the cluster; outside: the world; cluster: a node, the API server, a hostNetwork peer or a Service address;
  // unknown: no namespace, pod or identity says what it is (also an NFM end with no name: a host network pod, a Service the
  // reader may not be told of)
  where: 'pod' | 'outside' | 'cluster' | 'unknown'
}

// Cilium's reserved identities: 2, 9 and 10 are the world; the local CIDR identities start at 1<<24; 1 host, 3 unmanaged, 4 health,
// 5 init, 6 remote node, 7 kube-apiserver and 8 ingress are parts of the cluster itself
const WORLD_IDENTITIES = new Set([2, 9, 10])
const CIDR_IDENTITY = 1 << 24

/** What a Hubble end that names no namespace and no pod is, from its identity and whether its address is a Service's. */
export function hubbleWhere(e: { namespace?: string; pod?: string; identity?: number; service_address?: boolean }): ConnEnd['where'] {
  if (e.namespace || e.pod) return 'pod'
  if (e.service_address) return 'cluster'
  if (!e.identity) return 'unknown'
  return WORLD_IDENTITIES.has(e.identity) || e.identity >= CIDR_IDENTITY ? 'outside' : 'cluster'
}

export interface Conn {
  own: ConnEnd
  peer: ConnEnd
  // a connection counts 1 (Hubble), a row its bytes (NFM)
  weight: number
  // NFM's category of the row: whether the two ends are in different zones, also where a zone is not shown to this reader
  crossZones?: boolean
  // 'out': the app began it (Hubble), 'in': the peer did, '': NFM does not say which way the bytes went
  dir: 'out' | 'in' | ''
}

export interface ConnSet {
  source: ConnSource
  conns: Conn[]
  unit: 'connections' | 'bytes'
  // the answer was cut at its limit, so there may be more
  truncated: boolean
  // peers outside the reader's namespaces were shown by namespace only
  redacted: boolean
  // connections of the answer that name neither of the app's pods
  skipped: number
}

export interface Self { kind: string; namespace: string; name: string }

const flowEnd = (e: FlowEnd, self: Self): ConnEnd => ({
  namespace: e.namespace ?? '',
  pod: e.pod && !e.pod.endsWith('*') ? e.pod : '',
  workload: e.workload && e.namespace ? appId(e.workload.kind, e.namespace, e.workload.name) : '',
  label: flowEndLabel(e, self.namespace),
  ip: e.ip ?? '',
  node: e.node ?? '',
  az: '',
  outside: hubbleWhere(e) === 'outside',
  where: hubbleWhere(e),
})

/** The connections of a Hubble answer that one end of is the app (a workload's pod, or the pod), the app's end first. */
export function connsOfHubble(res: FlowAnswer, self: Self): ConnSet {
  const conns: Conn[] = []
  let skipped = 0
  for (const g of res.groups) {
    const out = flowIsSelf(g.source, self)
    const inn = flowIsSelf(g.destination, self)
    if (!out && !inn) { skipped++; continue }
    conns.push(out ? { own: flowEnd(g.source, self), peer: flowEnd(g.destination, self), weight: 1, dir: 'out' } : { own: flowEnd(g.destination, self), peer: flowEnd(g.source, self), weight: 1, dir: 'in' })
  }
  return { source: 'hubble', conns, unit: 'connections', truncated: res.truncated, redacted: !!res.redacted, skipped }
}

const nfmEnd = (e: NfmEnd, self: Self): ConnEnd => ({
  namespace: e.namespace ?? '',
  pod: e.pod ?? '',
  workload: e.workload && e.namespace ? appId(e.workload.kind, e.namespace, e.workload.name) : '',
  label: nfmPeerLabel(e, self.namespace),
  ip: e.ip ?? '',
  node: e.instance ?? '',
  az: e.az ?? '',
  // the App map reads the traffic inside the cluster only, so an end with no name is not outside it
  outside: false,
  where: e.namespace || e.pod || e.service ? 'pod' : 'unknown',
})

/** The rows of a Network Flow Monitor answer that one end of is the app, the app's end first, by bytes. NFM does not say which way the bytes went. */
export function connsOfNfm(res: NfmResult, self: Self): ConnSet {
  const conns: Conn[] = []
  let skipped = 0
  for (const r of res.rows) {
    const own = nfmIsSelf(r.local, self) ? r.local : nfmIsSelf(r.remote, self) ? r.remote : null
    if (!own) { skipped++; continue }
    const peer = own === r.local ? r.remote : r.local
    const crossZones = r.category === 'INTER_AZ' ? true : r.category === 'INTRA_AZ' ? false : undefined
    conns.push({ own: nfmEnd(own, self), peer: nfmEnd(peer, self), weight: Math.max(0, r.value), crossZones, dir: '' })
  }
  return { source: 'nfm', conns, unit: res.unit === 'Bytes' ? 'bytes' : 'connections', truncated: res.truncated, redacted: !!res.redacted, skipped }
}

/** A peer's identity on the screen: its pod, else its workload, else what it is called. */
export const peerKey = (e: ConnEnd): string => (e.pod ? `${e.namespace}/${e.pod}` : e.workload || e.label)

export type Pick = { side: 'own' | 'peer'; key: string }

/**
 * What lights up when a pod is held: for one of the app's pods, the peers it really had a connection with; for a peer, the app's pods
 * that did. The app's pods are named by pod name, the peers by peerKey; a workload key is lit when any of its pods is.
 */
export function relatedOf(conns: readonly Conn[], pick: Pick | null): { own: ReadonlySet<string>; peer: ReadonlySet<string> } | null {
  if (!pick) return null
  const own = new Set<string>()
  const peer = new Set<string>()
  for (const c of conns) {
    if (pick.side === 'own' ? c.own.pod === pick.key : peerKey(c.peer) === pick.key || c.peer.workload === pick.key) {
      own.add(c.own.pod)
      peer.add(peerKey(c.peer))
      if (c.peer.workload) peer.add(c.peer.workload)
    }
  }
  if (pick.side === 'own') own.add(pick.key)
  else peer.add(pick.key)
  return { own, peer }
}

/** The peers of a workload box: their pods (or the peer itself when it names no pod) with the connections they had. */
export function peersOfBox(conns: readonly Conn[], boxId: string): { key: string; label: string; count: number }[] {
  const by = new Map<string, { key: string; label: string; count: number }>()
  for (const c of conns) {
    if (c.peer.workload !== boxId) continue
    const key = peerKey(c.peer)
    const held = by.get(key)
    if (held) held.count += 1
    else by.set(key, { key, label: c.peer.pod || c.peer.label, count: 1 })
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

/** Connections whose peer is no box of the picture (an address, a namespace left unnamed by a grant, a workload not in the calls). */
export function unplacedCount(conns: readonly Conn[], boxIds: ReadonlySet<string>): number {
  return conns.filter((c) => !boxIds.has(c.peer.workload)).length
}

/** What the screen tells the chat of the connections read: the source, how many, whether cut or hidden, and the pod held. */
export function connectionsTold(state: 'idle' | 'reading' | 'failed' | 'read', set: ConnSet | null, pick: Pick | null, failure?: string): Record<string, unknown> {
  if (!set || state !== 'read') return { state, ...(failure ? { reason: failure } : {}) }
  return { state, source: set.source, unit: set.unit, count: set.conns.length, ...(set.truncated ? { truncated: true } : {}), ...(set.redacted ? { redacted: true } : {}), ...(set.source === 'hubble' ? { sample: true } : {}), ...(pick ? { held: pick.side === 'own' ? pick.key : 'a peer pod' } : {}) }
}
