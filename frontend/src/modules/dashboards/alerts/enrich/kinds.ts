// The alert names the alert window draws its context panel for, and what the panel reads for each (docs/dashboards.md,
// "Alert window panels"). The table is this code's: no setting changes it.

import { alertSubject } from '@/utils/scrapeLabels'

export type EnrichKind = 'crashLoop' | 'oom' | 'notReady' | 'jobFailed' | 'imagePull'

export const ENRICH_KINDS: readonly EnrichKind[] = ['crashLoop', 'oom', 'notReady', 'jobFailed', 'imagePull']

// The kube-prometheus names (KubePodCrashLooping, KubeNodeNotReady, KubeJobFailed, KubeContainerWaiting is not one: it
// names no cause) and the usual spellings of the same alerts.
export function enrichKindOf(alertname: string): EnrichKind | null {
  const n = alertname.toLowerCase()
  if (/crashloop/.test(n)) return 'crashLoop'
  if (/oomkill|containeroom|podoom|(^|[^a-z])oom([^a-z]|$)/.test(n)) return 'oom'
  if (/node(not ?ready|unreachable)/.test(n)) return 'notReady'
  if (/job(failed|fail)/.test(n)) return 'jobFailed'
  if (/imagepull|errimage/.test(n)) return 'imagePull'
  return null
}

// One read the panel may make, by name.
export type EnrichRead = 'pod' | 'previousLogs' | 'podMetrics' | 'node' | 'nodeEvents' | 'nodeMetrics' | 'job' | 'jobPods'

// The most reads one opening of the window makes (docs/dashboards.md: at most 4, the person's own keys, the window open).
export const MAX_ENRICH_READS = 4

export type EnrichTarget =
  | { kind: 'pod'; namespace: string; pod: string; container: string }
  | { kind: 'node'; node: string }
  | { kind: 'job'; namespace: string; job: string }

// What the alert is about, from its labels; null when they name none of the objects the kind reads.
export function enrichTarget(kind: EnrichKind, all: Record<string, string>): EnrichTarget | null {
  // the alert's name says its kind of object, so only labels a scrape moved are read elsewhere
  const labels = all.exported_namespace || all.exported_pod || all.exported_node ? alertSubject(all).labels : all
  const ns = labels.namespace
  if (kind === 'notReady') return labels.node ? { kind: 'node', node: labels.node } : null
  if (kind === 'jobFailed') return ns && labels.job_name ? { kind: 'job', namespace: ns, job: labels.job_name } : null
  return ns && labels.pod ? { kind: 'pod', namespace: ns, pod: labels.pod, container: labels.container ?? '' } : null
}

// The reads of one kind, in the order they are made. A pod's node is read once the pod says which node it is on.
export function enrichReads(kind: EnrichKind): EnrichRead[] {
  switch (kind) {
    case 'crashLoop':
    case 'oom':
      return ['pod', 'previousLogs', 'podMetrics', 'node']
    case 'imagePull':
      return ['pod']
    case 'notReady':
      return ['node', 'nodeEvents', 'nodeMetrics']
    case 'jobFailed':
      return ['job', 'jobPods']
  }
}

// Whether the alert is on the cluster the console is on: the reads go to the selected cluster, so for an alert of another
// cluster (the window opened by ?alert=) they would show another cluster's object of the same name. Nothing is read then.
export function onSelectedCluster(alertCluster: string, selected: string): boolean {
  return selected !== '' && (alertCluster === '' || alertCluster === selected)
}
