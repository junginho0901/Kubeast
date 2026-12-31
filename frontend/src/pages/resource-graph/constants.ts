// Resource Graph 페이지의 상수 / 순수 데이터 + statusColor helper
//
// frontend/src/pages/ResourceGraph.tsx 의 상단 lookup 테이블 + statusColor 추출.
// 행동 변화 0 — kind/edge 정의는 그대로 유지.

import type { ResourceGraphEdgeType } from '@/services/api'
import type { ColorMode } from '@/utils/colorMode'

// Kind → emoji icon
export const kindIcon: Record<string, string> = {
  Pod: '🔵', Deployment: '🚀', ReplicaSet: '📋', StatefulSet: '📊',
  DaemonSet: '👾', Job: '⚡', CronJob: '⏰', Service: '🌐',
  Ingress: '🔀', ConfigMap: '📝', Secret: '🔑',
  PersistentVolumeClaim: '💿', PersistentVolume: '💾',
  StorageClass: '🗄', ServiceAccount: '👤', Role: '🔐', ClusterRole: '🔐',
  RoleBinding: '🔗', ClusterRoleBinding: '🔗',
  HorizontalPodAutoscaler: '📈', NetworkPolicy: '🛡',
  EndpointSlice: '📡', Endpoints: '📡',
}

// Kind weight for layered layout (higher = further left/top). A Service sits on the row of the workloads it
// selects for.
export const kindWeight: Record<string, number> = {
  HorizontalPodAutoscaler: 1000,
  Ingress: 950,
  Service: 850,
  Deployment: 850, StatefulSet: 850, DaemonSet: 850,
  CronJob: 820, Job: 810,
  ReplicaSet: 800,
  Pod: 700,
  NetworkPolicy: 650,
  PersistentVolumeClaim: 600, PersistentVolume: 550, StorageClass: 500,
  ConfigMap: 400, Secret: 400,
  ServiceAccount: 300, Role: 250, ClusterRole: 250,
  RoleBinding: 200, ClusterRoleBinding: 200,
  EndpointSlice: 150, Endpoints: 150,
}

// An edge whose source kind sits below its target kind (EndpointSlice → Service, NetworkPolicy → Pod,
// StorageClass → PV, RoleBinding → Role, ServiceAccount → Deployment) is drawn from the target down to the
// source, with the arrowhead at its start: the layout keeps every edge going down the rows instead of
// looping back up across the graph.
export const pointsUp = (sourceKind: string, targetKind: string) =>
  (kindWeight[sourceKind] || 0) < (kindWeight[targetKind] || 0)

// A box's state: the colour it is drawn in and what the Issues filter keeps (warn, error).
export type NodeState = 'ok' | 'warn' | 'error' | 'other'

const STATE_COLOR: Record<NodeState, string> = { ok: '#22c55e', warn: '#eab308', error: '#ef4444', other: '#64748b' }
// Light: the page and the cards are white, where the default values read 1.9:1 to 3.8:1 (3:1 is WCAG 2.2 SC 1.4.11)
const STATE_COLOR_LIGHT: Record<NodeState, string> = { ok: '#15803d', warn: '#a16207', error: '#dc2626', other: '#64748b' }

const stateColors = (mode: ColorMode): Record<NodeState, string> =>
  mode === 'light' ? STATE_COLOR_LIGHT : STATE_COLOR

// Status → state
function statusState(status: string): NodeState {
  const s = status.toLowerCase()
  if (['running', 'active', 'bound', 'succeeded', 'clusterip', 'nodeport', 'loadbalancer'].some(k => s.includes(k))) return 'ok'
  if (['pending', 'terminating', 'progressing'].some(k => s.includes(k))) return 'warn'
  if (['failed', 'error', 'crashloopbackoff', 'imagepullbackoff', 'lost'].some(k => s.includes(k))) return 'error'
  return 'other'
}

// Status → border color
export function statusColor(status: string, mode: ColorMode = 'default'): string {
  return stateColors(mode)[statusState(status)]
}

const HEALTH_STATE: Record<string, NodeState> = { ok: 'ok', warn: 'warn', error: 'error' }

// A box's state: how the lists draw it (the server's health — a pod's Pods-list colour, a workload's summary
// status), else by its status text (Services, PVCs and the other kinds the lists give no colour).
export const nodeState = (n: { status?: string; health?: string }): NodeState => HEALTH_STATE[n.health ?? ''] ?? statusState(n.status || '')

export const nodeColor = (n: { status?: string; health?: string }, mode: ColorMode = 'default') => stateColors(mode)[nodeState(n)]

// The Issues filter keeps the boxes drawn yellow or red; the floating chat counts the same ones as problems.
export const isIssueNode = (n: { status?: string; health?: string }) => ['warn', 'error'].includes(nodeState(n))

// Edge type → style
export const edgeStyles: Record<string, { stroke: string; strokeDasharray?: string; label: string }> = {
  owns:           { stroke: '#94a3b8', label: 'owns' },
  selects:        { stroke: '#3b82f6', strokeDasharray: '5 5', label: 'selects' },
  mounts:         { stroke: '#a855f7', strokeDasharray: '5 5', label: 'mounts' },
  routes:         { stroke: '#22c55e', label: 'routes' },
  binds:          { stroke: '#f97316', strokeDasharray: '5 5', label: 'binds' },
  bound_to:       { stroke: '#d946ef', label: 'bound_to' },
  provisions:     { stroke: '#6b7280', strokeDasharray: '8 4', label: 'provisions' },
  hpa_targets:    { stroke: '#eab308', label: 'targets' },
  network_policy: { stroke: '#ef4444', strokeDasharray: '4 4', label: 'policy' },
  endpoint_of:    { stroke: '#06b6d4', strokeDasharray: '4 4', label: 'endpoint' },
  sa_used_by:     { stroke: '#f97316', strokeDasharray: '4 4', label: 'uses SA' },
  tls:            { stroke: '#14b8a6', strokeDasharray: '8 4', label: 'TLS' },
}

// Light lines: the same hues one or two steps darker, 3:1 or more on white and on the page (#f5f7f8)
const EDGE_STROKE_LIGHT: Record<string, string> = {
  owns: '#64748b', selects: '#2563eb', mounts: '#9333ea', routes: '#15803d', binds: '#ea580c', bound_to: '#c026d3',
  provisions: '#6b7280', hpa_targets: '#a16207', network_policy: '#dc2626', endpoint_of: '#0891b2', sa_used_by: '#ea580c', tls: '#0f766e',
}

export const edgeStroke = (type: string, mode: ColorMode = 'default'): string => {
  const own = mode === 'light' ? EDGE_STROKE_LIGHT : undefined
  // a kind this build does not know is drawn like owns, so it takes owns' colour of the mode
  return own?.[edgeStyles[type] ? type : 'owns'] ??(edgeStyles[type] || edgeStyles.owns).stroke
}

// A chosen legend chip is filled with the mode's ink, so its ground is the other brightness: it takes the other set of
// line colours, 3:1 and over on the fill. provisions' grey of the dark set is 2.8:1 on the darkest of them.
export const chosenChipStroke = (type: string, mode: ColorMode = 'default'): string => {
  if (mode !== 'light') return edgeStroke(type, 'light')
  return type === 'provisions' ? '#9ca3af' : edgeStroke(type)
}

// A line's word on the graph, in the legend and in the filter, in the UI language
export const edgeLabel = (type: string, tr: (key: string, fallback: string) => string) =>
  tr(`resourceGraph.edgeType.${type}`, (edgeStyles[type] || edgeStyles.owns).label)

// A policy line to a pod on its node's network is drawn and named apart: the network plugin decides if it applies.
export const edgeDrawn = (type: string, toHostNetwork: boolean, tr: (key: string, fallback: string) => string) =>
  type === 'network_policy' && toHostNetwork
    ? { strokeDasharray: '1 5', word: tr('resourceGraph.policyByPlugin', 'policy (host network: depends on the plugin)') }
    : {
        strokeDasharray: (edgeStyles[type] || edgeStyles.owns).strokeDasharray,
        word: edgeLabel(edgeStyles[type] ? type : 'owns', tr),
      }

export const SOURCE_GROUPS = [
  { id: 'workloads', label: 'Workloads', kinds: ['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob'], default: true },
  { id: 'network', label: 'Network', kinds: ['Service', 'Ingress', 'Endpoints', 'EndpointSlice', 'NetworkPolicy'], default: true },
  { id: 'storage', label: 'Storage', kinds: ['PersistentVolumeClaim', 'PersistentVolume', 'StorageClass'], default: true },
  { id: 'security', label: 'Security', kinds: ['ServiceAccount', 'Role', 'ClusterRole', 'RoleBinding', 'ClusterRoleBinding'], default: false },
  { id: 'configuration', label: 'Configuration', kinds: ['ConfigMap', 'Secret', 'HorizontalPodAutoscaler'], default: false },
]

export const ALL_KINDS = SOURCE_GROUPS.flatMap(g => g.kinds)
export const DEFAULT_KINDS = new Set(SOURCE_GROUPS.filter(g => g.default).flatMap(g => g.kinds))
export const ALL_EDGE_TYPES: ResourceGraphEdgeType[] = [
  'owns', 'selects', 'mounts', 'routes', 'binds',
  'bound_to', 'provisions', 'hpa_targets', 'network_policy', 'endpoint_of', 'sa_used_by', 'tls',
]

// what the graph can be grouped by, in the order the header lists them; the address holds these words too
export const GROUP_BYS = ['none', 'namespace', 'node', 'app', 'part-of', 'instance', 'name'] as const
export type GroupBy = (typeof GROUP_BYS)[number]
// the three that are a label of app.kubernetes.io/
export const LABEL_GROUP_BYS: ReadonlySet<GroupBy> = new Set<GroupBy>(['part-of', 'instance', 'name'])
