// Which data sources a cluster has, for the screens that offer a feature only when its source is there.
// Every source is on, off or unknown: an answer that has not come in, or could not be read, is unknown, never a guess.
// Nothing here reads the placeholder `prometheus.enabled: true` that useClusterFeatures shows before its answer.

import type { ClusterFeatures, PrometheusStatus, StoreFeature } from '@/services/api/types'
import { logNamesOf, NO_LOG_NAMES, type LogNames } from './logNames'

export type Presence = 'on' | 'off' | 'unknown'

export type LogStoreKind = 'loki' | 'victorialogs'
export type TraceStoreKind = 'tempo' | 'jaeger' | 'victoriatraces'
export type ProfileStoreKind = 'pyroscope' | 'parca'
export type ObsSourceId = 'prometheus' | LogStoreKind | TraceStoreKind | ProfileStoreKind | 'ai' | 'write'

export const OBS_SOURCE_IDS: readonly ObsSourceId[] = ['prometheus', 'loki', 'victorialogs', 'tempo', 'jaeger', 'victoriatraces', 'pyroscope', 'parca', 'ai', 'write']

/** What opens a log or trace read besides the module's own grant. */
export const OBS_READ_PERMISSION = 'resource.pod.read'
export const OBS_WRITE_PERMISSION = 'resource.dashboard.write'
export const OBS_AI_PERMISSION = 'ai.tool.dashboards_assist'

export interface ObsInput {
  cluster: string
  // the cluster's /cluster/features answer; undefined until it came in
  features: ClusterFeatures | null | undefined
  // the features could not be read
  featuresFailed?: boolean
  // GET /cluster/prometheus/status; undefined until it came in
  prometheus: PrometheusStatus | null | undefined
  // the status could not be read
  prometheusFailed?: boolean
  // the permission matrix is in (an answer not in counts every permission as unknown)
  permissionsReady?: boolean
  can: (permission: string) => boolean
  // the error of a read that failed (the features, else the status), for a screen that says why it has nothing to draw
  readError?: unknown
}

export interface ObsSources {
  cluster: string
  // one entry per source of OBS_SOURCE_IDS
  sources: Record<ObsSourceId, Presence>
  // per signal, with the stores (a list, so several stores of one signal need no new rule)
  // choices: the stores the cluster registered, by name (features, dashboards module on only; empty otherwise)
  // shared: the metrics store holds other clusters' series too; true only when the status said so
  metrics: { state: Presence; namespaceLimited: boolean; shared: boolean; choices: StoreFeature[] }
  // names: the label names a log query is written with (logNames.ts)
  logs: { state: Presence; unread?: boolean; stores: LogStoreKind[]; readable: boolean; choices: StoreFeature[]; names: LogNames }
  // nodeGraph: a node graph can be drawn from the cluster's traces (features.callGraph)
  traces: { state: Presence; unread?: boolean; stores: TraceStoreKind[]; readable: boolean; metricsQuery: boolean; nodeGraph: boolean; choices: StoreFeature[]; namespaceAttribute?: string }
  profiles: { state: Presence; unread?: boolean; stores: ProfileStoreKind[]; readable: boolean; choices: StoreFeature[] }
  // how often the metrics stores are scraped, by the source a query names ('' for none); absent while none is set or known
  scrapeIntervals?: Readonly<Record<string, string>>
  // features.callGraph: unknown until the features came in
  callGraph: Presence
  // the alert store (Alertmanager) of the cluster; not one of the nine sources
  alerts: Presence
  ai: Presence
  write: Presence
  // on when any of metrics, logs, traces is on; off when all are off; else unknown
  any: Presence
  // why a source is unknown when a read failed: that read's error (undefined while an answer has only not come in)
  readError?: unknown
}

const some = (...p: Presence[]): Presence => (p.includes('on') ? 'on' : p.every((x) => x === 'off') ? 'off' : 'unknown')

function metricsOf(i: ObsInput): ObsSources['metrics'] {
  const f = i.features
  if (!f || i.featuresFailed) return { state: 'unknown', namespaceLimited: false, shared: false, choices: [] }
  const namespaceLimited = f.prometheus?.namespaceLimited === true
  const choices = f.prometheus?.stores ?? []
  // the install's switch is off: no cluster has one
  if (f.prometheus?.enabled === false) return { state: 'off', namespaceLimited, shared: false, choices }
  if (i.prometheusFailed || !i.prometheus) return { state: 'unknown', namespaceLimited, shared: false, choices }
  return { state: i.prometheus.available ? 'on' : 'off', namespaceLimited, shared: i.prometheus.shared === true, choices }
}

function logsOf(i: ObsInput): ObsSources['logs'] {
  const f = i.features
  const readable = i.permissionsReady === false ? false : i.can(OBS_READ_PERMISSION)
  const names = f ? logNamesOf(f) : NO_LOG_NAMES
  if (!f || i.featuresFailed) return { state: 'unknown', stores: [], readable, choices: [], names }
  const here = f.logSearch?.enabled === true && !!i.cluster && (f.logSearch.clusters ?? []).includes(i.cluster)
  // a list that was not read may leave this cluster out: not known, not off
  if (!here) return { ...(f.logSearch?.enabled === true && f.logSearch.clustersUnread ? { state: 'unknown' as const, unread: true } : { state: 'off' as const }), stores: [], readable, choices: [], names }
  return { state: 'on', stores: [f.logSearch?.backend === 'victorialogs' ? 'victorialogs' : 'loki'], readable, choices: f.logSearch?.stores ?? [], names }
}

function tracesOf(i: ObsInput): ObsSources['traces'] {
  const f = i.features
  const readable = i.permissionsReady === false ? false : i.can(OBS_READ_PERMISSION)
  if (!f || i.featuresFailed) return { state: 'unknown', stores: [], readable, metricsQuery: false, nodeGraph: false, choices: [] }
  const here = f.traceStore?.enabled === true && !!i.cluster && (f.traceStore.clusters ?? []).includes(i.cluster)
  // a list that was not read may leave this cluster out: not known, not off
  if (!here) return { ...(f.traceStore?.enabled === true && f.traceStore.clustersUnread ? { state: 'unknown' as const, unread: true } : { state: 'off' as const }), stores: [], readable, metricsQuery: false, nodeGraph: false, choices: [] }
  const b = f.traceStore?.backend
  const store: TraceStoreKind = b === 'jaeger' || b === 'victoriatraces' ? b : 'tempo'
  return { state: 'on', stores: [store], readable, metricsQuery: store === 'tempo', nodeGraph: f.callGraph?.enabled === true, choices: f.traceStore?.stores ?? [], ...(f.traceStore?.namespaceAttribute ? { namespaceAttribute: f.traceStore.namespaceAttribute } : {}) }
}

function profilesOf(i: ObsInput): ObsSources['profiles'] {
  const f = i.features
  const readable = i.permissionsReady === false ? false : i.can(OBS_READ_PERMISSION)
  if (!f || i.featuresFailed) return { state: 'unknown', stores: [], readable, choices: [] }
  // the key is absent with the module or the store off: that is off, not unknown
  const here = f.profileStore?.enabled === true && !!i.cluster && (f.profileStore.clusters ?? []).includes(i.cluster)
  // a list that was not read may leave this cluster out: not known, not off
  if (!here) return { ...(f.profileStore?.enabled === true && f.profileStore.clustersUnread ? { state: 'unknown' as const, unread: true } : { state: 'off' as const }), stores: [], readable, choices: [] }
  // the kinds of the stores to choose from; with none listed, the install's one store, which is Pyroscope
  const choices = f.profileStore?.stores ?? []
  const kinds = (['pyroscope', 'parca'] as const).filter((k) => choices.some((c) => c.kind === k))
  return { state: 'on', stores: kinds.length ? [...kinds] : ['pyroscope'], readable, choices }
}

function callGraphOf(i: ObsInput): Presence {
  if (!i.features || i.featuresFailed) return 'unknown'
  return i.features.callGraph?.enabled === true ? 'on' : 'off'
}

function aiOf(i: ObsInput): Presence {
  if (!i.features || i.featuresFailed || i.permissionsReady === false) return 'unknown'
  return i.features.ai?.enabled !== false && i.can(OBS_AI_PERMISSION) ? 'on' : 'off'
}

function writeOf(i: ObsInput): Presence {
  if (i.permissionsReady === false) return 'unknown'
  return i.can(OBS_WRITE_PERMISSION) ? 'on' : 'off'
}

/** The sources of one cluster from the answers already read. Pure: the hook (useObsSources) reads, this decides. */
/** How soon the features of a cluster are read again while the list of its registered clusters is not read; none once it is. */
export const unreadListInterval = (query: { state: { data?: ClusterFeatures } }): number | false => {
  const f = query.state.data
  return [f?.logSearch, f?.traceStore, f?.profileStore].some((s) => s?.enabled === true && s.clustersUnread) ? 30_000 : false
}

export function obsSourcesOf(i: ObsInput): ObsSources {
  const metrics = metricsOf(i)
  const logs = logsOf(i)
  const traces = tracesOf(i)
  const profiles = profilesOf(i)
  const ai = aiOf(i)
  const write = writeOf(i)
  // a store kind is unknown while its signal is, off once the signal answered with another kind or none
  const has = (signal: Presence, list: string[], kind: string): Presence => (signal === 'unknown' ? 'unknown' : list.includes(kind) ? 'on' : 'off')
  const sources: Record<ObsSourceId, Presence> = {
    prometheus: metrics.state,
    loki: has(logs.state, logs.stores, 'loki'),
    victorialogs: has(logs.state, logs.stores, 'victorialogs'),
    tempo: has(traces.state, traces.stores, 'tempo'),
    jaeger: has(traces.state, traces.stores, 'jaeger'),
    victoriatraces: has(traces.state, traces.stores, 'victoriatraces'),
    pyroscope: has(profiles.state, profiles.stores, 'pyroscope'),
    parca: has(profiles.state, profiles.stores, 'parca'),
    ai,
    write,
  }
  return {
    cluster: i.cluster,
    sources,
    metrics,
    logs,
    traces,
    profiles,
    callGraph: callGraphOf(i),
    alerts: !i.features || i.featuresFailed ? 'unknown' : i.features.alertStore?.enabled === true && !!i.cluster && (i.features.alertStore.clusters ?? []).includes(i.cluster) ? 'on' : 'off',
    ai,
    write,
    any: some(metrics.state, logs.state, traces.state),
    ...(i.features?.prometheus?.scrapeIntervals ? { scrapeIntervals: i.features.prometheus.scrapeIntervals } : {}),
    ...(i.readError !== undefined && i.readError !== null ? { readError: i.readError } : {}),
  }
}

/** Whether a store of this name is there to pick: false while unknown (a list of choices is not offered on a guess). */
export function storeAvailable(s: ObsSources, store: string): boolean {
  if (store === 'prometheus') return s.metrics.state === 'on'
  if (store === 'loki' || store === 'victorialogs') return s.logs.stores.includes(store)
  // the name `tempo` stands for the TraceQL store of any trace backend
  if (store === 'tempo') return s.traces.state === 'on'
  if (store === 'jaeger' || store === 'victoriatraces') return s.traces.stores.includes(store)
  return false
}

/** The signal a data source name belongs to, or null for a name that is no store (an expression, a mixed source). */
export function signalOfStore(store: string | undefined): 'metrics' | 'logs' | 'traces' | null {
  if (store === 'prometheus') return 'metrics'
  if (store === 'loki' || store === 'victorialogs') return 'logs'
  if (store === 'tempo' || store === 'jaeger' || store === 'victoriatraces') return 'traces'
  return null
}

/** The "Cardinality" button: the cluster has a Prometheus of its own (not shared with other clusters) and the person's grant covers the whole cluster. */
export function cardinalityOffered(s: ObsSources): boolean {
  return s.metrics.state === 'on' && !s.metrics.namespaceLimited && !s.metrics.shared
}
