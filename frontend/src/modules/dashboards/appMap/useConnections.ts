import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { usePermission } from '@/hooks/usePermission'
import { networkFlowMonitorEnabledFor, networkFlowsEnabledFor } from '@/utils/features'
import type { ClusterFeatures } from '@/services/api/types'
import { errorText } from '../variableState'
import { statusOf } from '../panelState'
import { isCancelled, readConnections, readZoneMap, zonesKept, type ZoneMap } from './connectionsRead'
import type { ConnSet, ConnSource, Pick, Self } from './connections'

// The App map's connection reads. Nothing is read until ask() is called by a press; a read is one request of the source (and, for
// the zones of Hubble's nodes, the nodes list, which is kept 60 seconds).

export type Availability =
  | { state: 'unknown' }
  // why the buttons are not there: no source, Calico's pod sets, the permission
  | { state: 'none' | 'calico' | 'permission' }
  | { state: 'ready'; sources: ConnSource[] }

/** What the cluster reads connections from. Hubble first (it is live), then Network Flow Monitor; Calico's Whisker names a set of pods, not a pod. */
export function availabilityOf(features: ClusterFeatures | null | undefined, cluster: string, allowed: boolean): Availability {
  if (!features || !cluster) return { state: 'unknown' }
  const calico = features.networkFlows?.providers?.[cluster] === 'calico'
  const hubble = networkFlowsEnabledFor(features, cluster) && !calico
  const nfm = networkFlowMonitorEnabledFor(features, cluster)
  if (!hubble && !nfm) return { state: calico ? 'calico' : 'none' }
  if (!allowed) return { state: 'permission' }
  return { state: 'ready', sources: [...(hubble ? ['hubble' as const] : []), ...(nfm ? ['nfm' as const] : [])] }
}

export type ConnFailure = { kind: 'limited' | 'refused' | 'failed'; reason: string }

export interface Connections {
  availability: Availability
  source: ConnSource | null
  setSource: (s: ConnSource) => void
  // press: read the connections (with the nodes' zones when `zones`)
  ask: (zones?: boolean) => void
  pending: boolean
  set: ConnSet | null
  zoneMap: ZoneMap | null
  failure: ConnFailure | null
  pick: Pick | null
  setPick: (p: Pick | null) => void
}

const failureOf = (e: unknown): ConnFailure => {
  const status = statusOf(e)
  return { kind: status === 429 ? 'limited' : status === 403 ? 'refused' : 'failed', reason: errorText(e).slice(0, 200) }
}

export function useConnections(cluster: string, self: Self, on = true): Connections {
  const features = useClusterFeatures().data
  const { has } = usePermission()
  const qc = useQueryClient()
  const availability = availabilityOf(on ? features : undefined, cluster, has('resource.networkflow.read'))
  const sources = availability.state === 'ready' ? availability.sources : []
  const [chosen, setSource] = useState<ConnSource | null>(null)
  const source: ConnSource | null = chosen && sources.includes(chosen) ? chosen : sources[0] ?? null
  const [pick, setPick] = useState<Pick | null>(null)
  const read = useMutation({
    mutationFn: async (a: { source: ConnSource; zones: boolean; signal: AbortSignal }) => {
      const set = await readConnections(a.source, self, a.zones && a.source === 'hubble', a.signal)
      // the nodes' zones, for Hubble's ends: one read of the node list each minute, whatever the presses
      const zoneMap = a.zones && a.source === 'hubble' ? await zonesKept(() => qc.fetchQuery({ queryKey: ['dashboards', 'appmap', 'zones', cluster], queryFn: () => readZoneMap(a.signal), staleTime: 60_000, retry: false })) : null
      return { set, zoneMap }
    },
  })
  // another app or cluster: what was read is of the other
  const key = `${cluster}|${self.kind}|${self.namespace}|${self.name}`
  const { reset } = read
  // the read in flight ends when another is asked, another app or cluster is chosen, or the screen goes
  const inflight = useRef<AbortController | null>(null)
  useEffect(() => { inflight.current?.abort(); reset(); setPick(null) }, [key, reset])
  useEffect(() => () => inflight.current?.abort(), [])
  const { mutate } = read
  const ask = useCallback((zones = false) => {
    if (!source) return
    inflight.current?.abort()
    const ac = new AbortController()
    inflight.current = ac
    mutate({ source, zones, signal: ac.signal })
  }, [source, mutate])
  return {
    availability, source, setSource, ask,
    pending: read.isPending,
    set: read.data?.set ?? null,
    zoneMap: read.data?.zoneMap ?? null,
    failure: read.error && !isCancelled(read.error) ? failureOf(read.error) : null,
    pick, setPick,
  }
}
