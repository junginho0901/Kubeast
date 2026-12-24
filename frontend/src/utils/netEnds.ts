import type { NetflowEnd, NfmEnd, NfmRow } from '@/services/api/types'

// What the drawer's "Recent flows" and "Top talkers" and the dashboards module's App map say of the two ends of a
// connection: which end is the object, how a peer is named, which zones a row spans, how a value is written. One place, since
// the dashboards module cannot import the drawer's files.

export interface FlowSelf {
  kind: string
  namespace: string
  name: string
}

// isSelf: this end is the pod, or one of the workload's pods, the drawer shows. Calico names a pod set
// "<generateName>*", and the API server names such a pod generateName plus five random characters.
export function flowIsSelf(e: NetflowEnd, self: FlowSelf): boolean {
  if (e.namespace !== self.namespace) return false
  if (self.kind === 'Pod') {
    if (e.pod === self.name) return true
    const set = e.pod?.endsWith('*') ? e.pod.slice(0, -1) : ''
    return set !== '' && self.name.length === set.length + 5 && self.name.startsWith(set)
  }
  return e.workload?.kind === self.kind && e.workload?.name === self.name
}

// endLabel names an end the shortest clear way: its workload or pod (with the namespace when it differs), or its address.
export function flowEndLabel(e: NetflowEnd, namespace: string): string {
  const name = e.workload ? `${e.workload.kind}/${e.workload.name}` : e.pod
  if (name) return e.namespace && e.namespace !== namespace ? `${e.namespace}/${name}` : name
  if (e.namespace) return e.ip ? `${e.namespace} (${e.ip})` : e.namespace
  if (e.names?.length) return e.ip ? `${e.names[0]} (${e.ip})` : e.names[0]
  return e.ip || '-'
}

// The drawer's object: a pod, or a workload whose pods NFM names.
export type TalkerSelf = { kind: string; namespace: string; name: string }

export function nfmIsSelf(e: NfmEnd, self: TalkerSelf): boolean {
  if (e.namespace !== self.namespace) return false
  if (self.kind === 'Pod') return e.pod === self.name
  return e.workload?.kind === self.kind && e.workload?.name === self.name
}

// The two ends of a row from the object's side: its own pod and the peer. A row between two of its own pods
// (one workload talking to itself) keeps NFM's order.
export function nfmSides(r: NfmRow, self: TalkerSelf): { own: NfmEnd; peer: NfmEnd } {
  return nfmIsSelf(r.local, self) ? { own: r.local, peer: r.remote } : { own: r.remote, peer: r.local }
}

// A peer by its workload, pod or Service name (with its namespace when it is not the object's), else its address.
export function nfmPeerLabel(e: NfmEnd, namespace: string): string {
  const name = e.workload ? `${e.workload.kind}/${e.workload.name}` : e.pod || (e.service ? `Service/${e.service}` : '')
  if (name) return e.namespace && e.namespace !== namespace ? `${e.namespace}/${name}` : name
  if (e.namespace) return e.ip ? `${e.namespace} (${e.ip})` : e.namespace
  return e.ip || '-'
}

// Zones of a row: one zone, or the object's and the peer's when they differ.
export function zones(own: NfmEnd, peer: NfmEnd): string {
  if (!own.az && !peer.az) return '-'
  if (!peer.az || own.az === peer.az) return own.az || '-'
  return `${own.az || '?'} → ${peer.az}`
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

// A value in NFM's unit: bytes as people read them, counts as they are.
export function formatValue(value: number, unit?: string): string {
  if (unit !== 'Bytes') return value.toLocaleString('en-US')
  let v = value
  let i = 0
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024
    i++
  }
  return i === 0 ? `${v} B` : `${v.toFixed(1)} ${UNITS[i]}`
}
