import type { NodeMetric } from './clusterNodeHelpers'

/**
 * What the Nodes page takes of its usage read: a cluster that no longer serves metrics.k8s.io shows no usage, those read
 * before included (as Monitoring's tab does); a refusal is already down. The usage counts of the chat and the card's
 * rows need rows: an empty answer or a read on its way holds none, so `notRead` is true for them.
 */
export function nodeUsageOf(read: { data: NodeMetric[] | undefined; refused: boolean; notServed: boolean }): { metrics: NodeMetric[] | undefined; hasUsage: boolean; notRead: boolean } {
  const metrics = read.notServed ? undefined : read.data
  const hasUsage = Array.isArray(metrics) && metrics.length > 0
  return { metrics, hasUsage, notRead: read.refused || !hasUsage }
}
