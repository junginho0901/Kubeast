import type { AIContextInput } from '@/hooks/useAIContext'
import type { AlertIncidentSummary } from '@/services/api/alertInbox'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'

/**
 * What the Incidents tab tells the floating chat: the incidents with the earlier read kept when a refresh failed, or the failed first read with
 * its reason. It has a source of its own: the inbox holds the page's base layer under every tab, and a second base is dropped.
 */
export function incidentsLayer(i: { cluster: string; items: AlertIncidentSummary[] | undefined; total?: number; openOnly?: boolean; error: unknown }): AIContextInput | null {
  const { cluster, items, openOnly, error } = i
  if (items) {
    const total = i.total ?? items.length
    const cut = total > items.length
    const open = items.filter((x) => x.state === 'open').length
    // the list holds the most recently updated: over its limit an open count is of those, unless only open ones were asked
    const said = openOnly
      ? cut ? `${total} open, the ${items.length} most recently updated listed` : `${open} open (closed ones not listed)`
      : cut ? `${open} open among the ${items.length} most recently updated of ${total}` : `${open} open of ${items.length}`
    return {
      source: 'IncidentList', part: true,
      // a list read as empty and then not read again says so: "0 open of 0" would read as none now
      summary: error && items.length === 0
        ? `incidents: refresh failed, the read could not be made (${failureText(error)})`
        : `incidents: ${said}${error ? ` — refresh failed: ${failureText(error)}` : ''}`,
      data: {
        cluster,
        ...(openOnly ? { open_only: true } : {}),
        ...(cut ? { total_incidents: total, listed_incidents: items.length } : {}),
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
