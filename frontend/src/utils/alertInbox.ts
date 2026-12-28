import type { AlertInboxItem, AlertStoreAlert } from '@/services/api/alertInbox'
import type { ClusterFeatures } from '@/services/api/types'
import type { ResourceDetailTarget } from '@/components/ResourceDetailContext'
import { detailTarget } from '@/components/resource-detail/crDetail'
import { aiEnabled, alertInvestigationEnabled } from '@/utils/features'
import { alertSubject, certainlyCollectorPod, scrapeLabels, WORKLOAD_LABELS, collectorPod } from '@/utils/scrapeLabels'

// The object an alert is about, from the labels kube-state-metrics and the kube-prometheus rules put on it:
// the most specific one first. `service` is left out (it names the scrape target there, not the object).
const NAMESPACED: [string, string][] = [
  ['pod', 'Pod'], ['deployment', 'Deployment'], ['statefulset', 'StatefulSet'], ['daemonset', 'DaemonSet'],
  ['job_name', 'Job'], ['cronjob', 'CronJob'], ['persistentvolumeclaim', 'PersistentVolumeClaim'],
  ['horizontalpodautoscaler', 'HorizontalPodAutoscaler'], ['replicaset', 'ReplicaSet'],
  ['poddisruptionbudget', 'PodDisruptionBudget'], ['resourcequota', 'ResourceQuota'], ['ingress', 'Ingress'],
  ['configmap', 'ConfigMap'],
]
const CLUSTER_SCOPED: [string, string][] = [['node', 'Node'], ['persistentvolume', 'PersistentVolume']]

export function alertResource(all: Record<string, string>): ResourceDetailTarget | null {
  const { labels, service } = alertSubject(all)
  const namespace = labels.namespace
  // a custom resource's: kube-state-metrics' custom resource state metrics label every series with
  // customresource_group, _version and _kind, and name the object as their config's labelsFromPath does — `name`, or
  // the kind in lower case as its own metrics do
  const crKind = labels.customresource_kind
  const crName = crKind ? labels[crKind.toLowerCase()] || labels.name : ''
  if (crKind && crName && labels.customresource_group && labels.customresource_version) {
    return detailTarget(crKind, crName, namespace, `${labels.customresource_group}/${labels.customresource_version}`)
  }
  if (namespace) {
    for (const [label, kind] of NAMESPACED) if (labels[label]) return { kind, namespace, name: labels[label] }
    if (service) return { kind: 'Service', namespace, name: labels.service }
  }
  for (const [label, kind] of CLUSTER_SCOPED) if (labels[label]) return { kind, name: labels[label] }
  return null
}

// The namespace of what the alert is about: the server keeps the `namespace` label, which is the collector's where the
// scrape moved the object's.
export function alertNamespace(a: Pick<AlertInboxItem, 'labels' | 'namespace'>): string {
  return alertSubject(a.labels).labels.namespace || a.namespace
}

// No object is offered although the labels name a Pod or a Node: it is the collector's, or may be.
export function alertTargetUnsure(labels: Record<string, string>): boolean {
  return !!(labels.pod || labels.exported_pod || labels.node) && !alertResource(labels)
}

// The alert in the inbox, with its cluster so that the console is on it when the page draws.
export function inboxAlertHref(a: Pick<AlertInboxItem, 'id' | 'cluster'>): string {
  return `/alerts?alert=${encodeURIComponent(a.id)}${a.cluster ? `&cluster=${encodeURIComponent(a.cluster)}` : ''}`
}

// The labels a silence takes its object from, the first the alert carries. The two cluster-scoped ones are last.
const SILENCE_LABELS = ['pod', 'deployment', 'statefulset', 'daemonset', 'job_name', 'cronjob', 'persistentvolumeclaim',
  'horizontalpodautoscaler', 'replicaset', 'configmap', 'node', 'persistentvolume']

// The conditions a silence of this alert starts from: its name, namespace and the object it is about — narrow, so
// it mutes this alert and not its neighbours. The cluster label is left out (the server adds it). What the alert is
// about is guessed (alertResource); a silence leaves the `pod` out only when it is certainly a collector's, else it
// asks both the Pod and the object: a wrong guess must not widen it.
export function silenceStart(labels: Record<string, string>, clusterLabel = 'cluster'): Record<string, string> {
  const usable = (label: string) => !!labels[label] && label !== clusterLabel
  const out: Record<string, string> = {}
  const take = (keys: string[]) => {
    for (const key of keys) if (usable(key)) out[key] = labels[key]
    return out
  }
  const subject = alertSubject(labels)
  if (subject.moved) {
    // the object's labels are asked under the names the alert carries them; with none, the exporter's Pod stays
    const { labels: view, actual } = subject
    const crName = [view.customresource_kind?.toLowerCase() ?? '', 'name'].find((k) => !!view[k])
    const object = ['pod', ...WORKLOAD_LABELS, ...(subject.service ? ['service'] : []), 'node', 'persistentvolume'].find((k) => !!view[k] && usable(actual(k)))
    const keys = view.customresource_kind && crName ? ['customresource_group', 'customresource_kind', crName]
      : object ? [actual(object)] : ['pod']
    return take(['alertname', 'namespace', 'exported_namespace', ...keys])
  }
  const namespaced = !!labels.namespace
  const first = SILENCE_LABELS.find((label) => (namespaced || label === 'node' || label === 'persistentvolume') && usable(label))
  let keys = first ? [first] : []
  if (first === 'pod') {
    const scraped = scrapeLabels(labels).length > 0
    // a custom resource's series name it by `name` or by its kind
    const crName = [labels.customresource_kind?.toLowerCase() ?? '', 'name'].find(usable)
    const named = scraped && labels.customresource_kind && crName
      ? ['customresource_group', 'customresource_kind', crName].filter(usable)
      : [...WORKLOAD_LABELS, ...(subject.service ? ['service'] : []), ...(scraped ? ['node', 'persistentvolume'] : [])].filter(usable).slice(0, 1)
    // with no label of a scrape or of the Pod itself, a collector's Pod is what a rule kept beside a Node: asked too
    const bare = !scraped && !['uid', 'job', 'instance', 'service', 'endpoint'].some((k) => !!labels[k])
    keys = named.some((k) => k !== 'node' && k !== 'persistentvolume') && certainlyCollectorPod(labels) ? named
      : ['pod', ...named, ...(bare && collectorPod(labels.pod) ? ['node'] : [])]
  } else if (namespaced && (!first || first === 'node' || first === 'persistentvolume')) {
    // a Node alone may be the scrape's relabel: the object beside it is asked too
    keys = [...keys, ...WORKLOAD_LABELS.filter(usable).slice(0, 1)]
  }
  // exported_pod and exported_node without a namespace: asked as they are, beside what the scrape kept
  return take(['alertname', 'namespace', ...keys, 'exported_pod', 'exported_node'])
}

// What the alert store says now about a firing inbox alert: "firing", "silenced", "inhibited", "absent" (the
// store holds no such alert — the resolved notification did not come) or null (no store for this cluster, not
// asked yet, or its list was cut short so absence proves nothing). A resolved alert is not asked about.
// An alert of Kubeast's engine is in the store only if a contact point hands it over, which the inbox does not know:
// it is told by the name the engine gave it there, and one that is not found is null, never "absent".
export type LiveState = 'firing' | 'silenced' | 'inhibited' | 'absent'

// The condition of the store's read that the alert does not meet ("" when it meets them all): a read limited by the
// cluster's label says nothing about an alert that does not carry that value.
export function outsideStoreRead(labels: Record<string, string> | undefined, filter: string[] | undefined): string {
  return filter?.find((matcher) => {
    const m = /^([^=]+)="(.*)"$/s.exec(matcher)
    return !!m && (labels?.[m[1]] ?? '') !== m[2].replace(/\\(["\\])/g, '$1')
  }) ?? ''
}

export function liveStateOf(
  item: Pick<AlertInboxItem, 'status' | 'fingerprint' | 'source' | 'cluster'> & { labels?: Record<string, string> },
  store: { alerts: AlertStoreAlert[]; truncated: boolean; filter?: string[] } | undefined,
): LiveState | null {
  if (!store || item.status === 'resolved') return null
  const engine = item.source === 'engine'
  const found = store.alerts.find((a) => (engine ? a.engineAlert === `${item.cluster}/${item.fingerprint}` : a.fingerprint === item.fingerprint))
  if (!found) return engine || store.truncated || outsideStoreRead(item.labels, store.filter) ? null : 'absent'
  if (found.state === 'silenced' || found.state === 'inhibited') return found.state
  return 'firing'
}

// The "Alertmanager now" line of a firing alert: the store's state, or why it is not known — the store's list was
// cut at its limit before this alert (with the answer's numbers), the store has not answered yet, it failed, or the
// cluster has no alert store. Null for a resolved alert, which the store is not asked about, and for an engine's alert
// the store's answer does not hold.
export type LiveLine =
  | { state: LiveState }
  | { unknown: 'cut'; listed: number; total: number }
  | { unknown: 'filtered'; condition: string }
  | { unknown: 'limited'; seconds: number }
  | { unknown: 'loading' | 'failed' | 'none' }

// how often the page reads the store while nothing refuses it
const STORE_READ_S = 60

// A read the server refused at the user's per-minute budget (alertStore.perUserPerMinute): the seconds its Retry-After
// names until the next is taken. Null for any other failure.
export function storeLimited(error: unknown): { retryAfter: number } | null {
  const res = (error as { response?: { status?: number; headers?: Record<string, unknown> } } | null)?.response
  if (res?.status !== 429) return null
  const seconds = Number(res.headers?.['retry-after'])
  return { retryAfter: seconds > 0 ? Math.ceil(seconds) : STORE_READ_S }
}

// When the page reads the store next: as the server said after a refusal, else on its minute.
export function storeRefetchMs(error: unknown): number {
  return (storeLimited(error)?.retryAfter ?? STORE_READ_S) * 1000
}

// The seconds left of a refusal's wait, for the screen: at least 1 until the next read has answered.
export function storeLimitedSeconds(until: number | null, now: number): number | null {
  return until === null ? null : Math.max(1, Math.ceil((until - now) / 1000))
}

export function liveLineOf(
  item: Pick<AlertInboxItem, 'status' | 'fingerprint' | 'source' | 'cluster'> & { labels?: Record<string, string> },
  store: { on: boolean; answer?: { alerts: AlertStoreAlert[]; total: number; truncated: boolean; filter?: string[] }; failed: boolean; limited?: number | null },
): LiveLine | null {
  if (item.status === 'resolved') return null
  if (item.source === 'engine') {
    const found = store.on ? liveStateOf(item, store.answer) : null
    return found ? { state: found } : null
  }
  if (!store.on) return { unknown: 'none' }
  if (!store.answer && typeof store.limited === 'number') return { unknown: 'limited', seconds: store.limited }
  if (!store.answer) return { unknown: store.failed ? 'failed' : 'loading' }
  const state = liveStateOf(item, store.answer)
  if (state) return { state }
  const condition = outsideStoreRead(item.labels, store.answer.filter)
  if (condition) return { unknown: 'filtered', condition }
  return { unknown: 'cut', listed: store.answer.alerts.length, total: store.answer.total }
}

// The severity filter's values: the three every rule set uses, then any other the cluster's alerts carry (the inbox
// answer's severities — kube-prometheus' Watchdog is "none") and the one chosen.
export function severityChoices(carried: string[] | undefined, chosen: string): string[] {
  return [...new Set(['critical', 'warning', 'info', ...(carried ?? []), ...(chosen ? [chosen] : [])])]
}

// An alert store answer cut at its limit (alertStore.maxAlerts): how many alerts it listed and how many match in
// all. The limit itself is not in the answer; a cut list is as long as the limit. Null when nothing was cut.
export function storeCut(answer: { alerts: unknown[]; total: number; truncated: boolean } | undefined): { listed: number; total: number } | null {
  if (!answer?.truncated) return null
  return { listed: answer.alerts.length, total: answer.total }
}

// The inbox (ai-service) answers only with alert investigation on, which the server reports off with AI off; features that could not be read ask it.
export type InboxState = 'wait' | 'on' | 'off' | 'aiOff'
export function inboxState(features: ClusterFeatures | undefined, featuresPlaceholder: boolean): InboxState {
  if (featuresPlaceholder) return 'wait'
  if (!features || alertInvestigationEnabled(features)) return 'on'
  return aiEnabled(features) ? 'off' : 'aiOff'
}

// The silence window's preview answers the conditions it was asked for once typing paused: while the conditions on
// screen differ from those, its alerts are not the ones these would mute, so it is not drawn.
export function previewAnswers(asked: readonly object[], conditions: readonly object[]): boolean {
  return JSON.stringify(asked) === JSON.stringify(conditions)
}

// The clusters asked in one inbox read: the server takes INBOX_CLUSTERS_MAX. Over it the selected one is kept.
export const INBOX_CLUSTERS_MAX = 50

export function inboxClusterIds(ids: string[], selected: string, max = INBOX_CLUSTERS_MAX): string[] {
  const first = ids.includes(selected) ? [selected] : []
  return [...first, ...ids.filter((id) => id !== selected).sort()].slice(0, max).sort()
}
