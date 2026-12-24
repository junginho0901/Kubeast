import type { TFunction } from 'i18next'

import { failureText } from '@/utils/failureText'
import { forbiddenResourceFromUrl } from '@/utils/forbiddenResource'
import { formatTime } from '@/utils/time'
import { failureFields } from '@/utils/aiContext/readFailure'

// Numbers a screen could not show because their read failed (`<part>_error`, with the reason the screen gives) or the
// cluster has no metrics-server (`metrics_unavailable`), told to the floating chat in the words the screen says where
// the numbers would be: the Dashboard's top cards and its cluster metrics card. The screen's own layer has no numbers
// then; a refusal is the screen's `<part>_refused`. Monitoring's tabs, which draw their numbers themselves, tell the
// chat from their own layer.
export const METRICS_NOT_READ = 'MetricsNotRead'

export type NotRead = { summary: string; data: Record<string, unknown> }

/** The Dashboard's top pods and nodes cards, as DashboardTopResources draws them once the first read ended. */
export function topResourcesNotRead(t: TFunction, read: {
  loading: boolean
  answer?: { top_pods?: unknown; top_nodes?: unknown }
  failed: boolean
  error?: unknown
  metricsUnavailable: boolean
}): NotRead | null {
  if (read.loading && !read.answer) return null
  if (read.metricsUnavailable) {
    return { summary: t('dashboard.metrics.unavailable', { defaultValue: 'Metrics server not available for this cluster.' }), data: { metrics_unavailable: true } }
  }
  if (!read.failed) return null
  const reason = failureText(read.error)
  const data = {
    ...(!read.answer?.top_pods ? { top_pods_error: { reason } } : {}),
    ...(!read.answer?.top_nodes ? { top_nodes_error: { reason } } : {}),
  }
  if (Object.keys(data).length === 0) return null
  return { summary: t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason }), data }
}

/** A section whose numbers the cluster's Prometheus did not answer, in the words the screen says where they would be. */
export function prometheusNotRead(title: string, text: string, reason: string): NotRead {
  return { summary: `${title}: ${text}`, data: { section: title, prometheus_not_answering: reason } }
}

/**
 * The Nodes page's usage card, in the words it says: a refusal (the card is down), a failed read again that kept the
 * usage (a line under it), or a read that never answered. A cluster without metrics-server is the card's own words.
 */
export function nodeMetricsNotRead(t: TFunction, read: {
  refused: { reason: string } | null
  failure: { reason: string; at: string } | null
  error?: unknown
  hasData: boolean
  unavailable: boolean
}): NotRead | null {
  if (read.refused) {
    return { summary: t('common.forbiddenEmpty', { defaultValue: 'You do not have permission to view {{resource}} in this cluster.', resource: forbiddenResourceFromUrl('/cluster/metrics/nodes') }), data: failureFields('node_metrics', read.error) }
  }
  if (read.unavailable && !read.hasData) {
    return { summary: t('nodes.top.unavailable', { defaultValue: 'Metrics server not available for this cluster.' }), data: { metrics_unavailable: true } }
  }
  // an earlier answer with no rows kept nothing: the card says the usage is unavailable, so the chat says the read failed
  if (read.failure && read.hasData) {
    return { summary: t('common.refreshFailed', { defaultValue: 'Refresh failed at {{time}}: {{reason}}', time: formatTime(read.failure.at), reason: read.failure.reason }), data: { ...failureFields('node_metrics', read.error), kept_from_earlier_read: true } }
  }
  if (read.error && !read.hasData) {
    return { summary: t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(read.error) }), data: failureFields('node_metrics', read.error) }
  }
  return null
}
