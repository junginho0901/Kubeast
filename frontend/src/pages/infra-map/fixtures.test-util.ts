// The five reads of an Infra Map, made up to a given size.
import type { PodMap, ServiceInfo } from '@/services/api/types'
import { ZONE_LABEL, type InfraMapReads } from './model'

export interface PodSpec {
  ns?: string
  /** "" = not scheduled */
  node?: string
  health?: 0 | 1 | 2
  app?: string
  ended?: boolean
}

export function podMap(specs: PodSpec[]): PodMap {
  const map: PodMap = { nodes: [], namespaces: [], owners: [], labels: [], reasons: ['Running', 'Pending', 'Error'], pods: [], read_namespaces: null, total: specs.length, limit: 3000, over: false, revision: 'r', source: 'index' }
  const place = <T,>(list: T[], value: T, same: (a: T) => boolean = (a) => a === value) => {
    const i = list.findIndex(same)
    return i >= 0 ? i : list.push(value) - 1
  }
  specs.forEach((p, i) => {
    const set = p.app ? place(map.labels, { app: p.app }, (l) => l.app === p.app) : -1
    map.pods.push([`pod-${String(i).padStart(4, '0')}`, place(map.namespaces, p.ns ?? 'shop'), place(map.nodes, p.node ?? 'n1'), -1, set, p.health ?? 0, p.health ?? 0, 0, p.ended ? 1 : 0])
  })
  return map
}

export function svc(name: string, app: string | null, namespace = 'shop'): ServiceInfo {
  return { name, namespace, type: 'ClusterIP', ports: [], selector: app === null ? null : { app }, created_at: '' }
}

export function node(name: string, zone = 'a', status = 'Ready') {
  return { name, status, labels: (zone ? { [ZONE_LABEL]: zone } : {}) as Record<string, string> }
}

export function reads(over: Partial<InfraMapReads> = {}): InfraMapReads {
  return {
    pods: podMap([]),
    nodes: { items: [] },
    services: { items: [] },
    ingresses: { items: [] },
    routes: { items: [] },
    namespace: '',
    clusterWide: true,
    ...over,
  }
}
