import type { AIContextInput } from '@/hooks/useAIContext'
import type { AlertIncidentSummary } from '@/services/api/alertInbox'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'

/**
 * What the Incidents tab tells the floating chat: the incidents with the earlier read kept when a refresh failed, or the failed first read with
 * its reason. It has a source of its own: the inbox holds the page's base layer under every tab, and a second base is dropped.
 */
export function incidentsLayer(i: { cluster: string; items: AlertIncidentSummary[] | undefined; error: unknown }): AIContextInput | null {
  const { cluster, items, error } = i
  if (items) {
    return {
      source: 'IncidentList', part: true,
      // a list read as empty and then not read again says so: "0 open of 0" would read as none now
      summary: error && items.length === 0
        ? `incidents: refresh failed, the read could not be made (${failureText(error)})`
        : `incidents: ${items.filter((x) => x.state === 'open').length} open of ${items.length}${error ? ` — refresh failed: ${failureText(error)}` : ''}`,
      data: {
        cluster,
        incidents: items.slice(0, 50).map((x) => ({
          title: x.title, state: x.state, alerts: x.alert_count, suggested: x.suggested_count || undefined,
          top_severity: x.top_severity || undefined, first_at: x.first_at ?? undefined, last_at: x.last_at ?? undefined,
        })),
        ...(error ? failureFields('refresh', error) : {}),
      },
    }
  }
  return error ? { source: 'IncidentList', part: true, summary: `incidents: could not be read (${failureText(error)})`, data: { cluster, ...failureFields('', error) } } : null
}
