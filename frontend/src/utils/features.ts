import type { AttachmentLimits, ClusterFeatures } from '@/services/api/types'

// Chart ai.enabled, as /cluster/features reports it. Unknown (older server, no
// answer yet) counts as on, so a slow features call never hides the AI entry points.
export function aiEnabled(features?: ClusterFeatures | null): boolean {
  return features?.ai?.enabled !== false
}

// Chart ai.attachments: the limits of files in a chat question, or null when off (unknown counts as off, as for cost).
export function attachmentLimits(features?: ClusterFeatures | null): AttachmentLimits | null {
  const a = features?.ai?.enabled !== false ? features?.ai?.attachments : undefined
  return a && typeof a === 'object' && a.maxRequestMB > 0 ? a : null
}

// AIGate and the MCP card: 'wait' while the features are their placeholder (unless the cluster list they wait for failed); unknown as above.
export type AIState = 'wait' | 'on' | 'off'
export function aiState(features: ClusterFeatures | null | undefined, featuresPlaceholder: boolean, clusterListFailed = false): AIState {
  if (featuresPlaceholder && !clusterListFailed) return 'wait'
  return aiEnabled(features) ? 'on' : 'off'
}

// Chart features.cost.enabled: the Cost page and the optimization table's cost
// columns. Unknown counts as off — an older server has no /cluster/cost to show.
export function costEnabled(features?: ClusterFeatures | null): boolean {
  return features?.cost?.enabled === true
}

// Chart features.policyReports.enabled: Security → Policy Reports and the
// drawer's "Policy violations" section. Unknown counts as off, as for cost.
export function policyReportsEnabled(features?: ClusterFeatures | null): boolean {
  return features?.policyReports?.enabled === true
}

// Chart features.logSearch for this cluster: the log store keeps its logs. Unknown counts as off, as for cost.
export function logSearchEnabledFor(features: ClusterFeatures | null | undefined, clusterId: string): boolean {
  return features?.logSearch?.enabled === true && !!clusterId && (features.logSearch.clusters ?? []).includes(clusterId)
}

// Chart features.networkFlows for this cluster: Kubeast reads its Hubble Relay. Unknown counts as off.
export function networkFlowsEnabledFor(features: ClusterFeatures | null | undefined, clusterId: string): boolean {
  return features?.networkFlows?.enabled === true && !!clusterId && (features.networkFlows.clusters ?? []).includes(clusterId)
}

// Chart features.networkFlowMonitor: whether the cluster has a Network Flow Monitor monitor. Unknown counts as off.
export function networkFlowMonitorEnabledFor(features: ClusterFeatures | null | undefined, clusterId: string): boolean {
  return features?.networkFlowMonitor?.enabled === true && !!clusterId && (features.networkFlowMonitor.clusters ?? []).includes(clusterId)
}

// Chart features.alertStore for this cluster: Kubeast reads its Alertmanager (the Alerts page's live state and Silences tab). Unknown counts as off.
export function alertStoreEnabledFor(features: ClusterFeatures | null | undefined, clusterId: string): boolean {
  return features?.alertStore?.enabled === true && !!clusterId && (features.alertStore.clusters ?? []).includes(clusterId)
}

// Chart features.tracing: the URL templates of trace links, or undefined when off. Unknown counts as off.
export function traceTemplates(features?: ClusterFeatures | null): { traceUrl?: string; searchUrl?: string } | undefined {
  const t = features?.tracing
  return t?.enabled ? { traceUrl: t.traceUrl || undefined, searchUrl: t.searchUrl || undefined } : undefined
}

// Chart features.sharedWatch.firstRows: a shared list asks for its first rows over its watch's socket (services/firstRows).
// Unknown counts as off: a server that does not report it does not send them.
export function firstRowsEnabled(features?: ClusterFeatures | null): boolean {
  return features?.sharedWatch?.firstRows === true
}

// Chart features.traceStore for this cluster: Kubeast reads its traces itself. Unknown counts as off.
export function traceStoreEnabledFor(features: ClusterFeatures | null | undefined, clusterId: string): boolean {
  return features?.traceStore?.enabled === true && !!clusterId && (features.traceStore.clusters ?? []).includes(clusterId)
}

// Chart nodeShell.enabled off, as /cluster/features says it: the server refuses every node shell. Unknown (an older
// server, or no answer yet) counts as on.
export function nodeShellOff(features?: ClusterFeatures | null): boolean {
  return features?.nodeShell?.enabled === false
}

// Chart modules.<name>.enabled, as /cluster/features names the modules on. Unknown counts as off.
export function moduleOn(features: ClusterFeatures | null | undefined, name: string): boolean {
  return (features?.modules?.enabled ?? []).includes(name)
}

// Chart features.alertInvestigation.enabled (with AI on): Admin → Investigations.
// Unknown counts as off, as for cost.
export function alertInvestigationEnabled(features?: ClusterFeatures | null): boolean {
  return features?.alertInvestigation?.enabled === true
}
