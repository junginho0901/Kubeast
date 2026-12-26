import type { AlertIncidentDetail, AlertIncidentSummary, InvestigateNowState } from '@/services/api/alertInbox'
import { investigateNowView, type InvestigateNowView } from './investigateNow'
import { formatTime } from './time'

type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

// The incidents view of the Alerts inbox. The server groups alerts by a fixed rule (alertInbox incidents); what is
// worked out here is only what the screen shows of an incident and of its "Investigate incident" button.

const RANK: Record<string, number> = { critical: 4, error: 3, warning: 2, info: 1 }

export function severityRank(value: string): number {
  return RANK[(value || '').trim().toLowerCase()] ?? 0
}

// Open ones first, then the most severe, then the newest change; a closed one goes last whatever its severity.
export function sortIncidents(items: AlertIncidentSummary[]): AlertIncidentSummary[] {
  return [...items].sort((a, b) => {
    if ((a.state === 'open') !== (b.state === 'open')) return a.state === 'open' ? -1 : 1
    const bySeverity = severityRank(b.top_severity) - severityRank(a.top_severity)
    if (bySeverity !== 0) return bySeverity
    return b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id)
  })
}

// "Investigate incident" is the alert window's button for the incident's alerts together: hidden for a user without
// resource.alert.investigate, while the incident's investigation is queued, running or done, and for an incident with
// no alert left; otherwise shown, enabled or with the reason it is not.
export function investigateIncidentView(state: InvestigateNowState | undefined, tr: Tr): InvestigateNowView {
  if (!state || state.reason === 'no_alerts') return { show: false, enabled: false, note: '' }
  return investigateNowView(state, tr)
}

// "Investigate again": the incident's investigation is done, and the user may investigate (the server says
// `investigated` only after `forbidden`). A queued or running one has no button; a press queues one new one.
export function canInvestigateAgain(state: InvestigateNowState | undefined, investigationStatus: string | undefined): boolean {
  return !!state && state.reason === 'investigated' && investigationStatus === 'done'
}

// The line beside an investigation that alerts of the incident came after (one that fired again among them), or null: it
// did not read them.
export function alertsSinceText(investigation: AlertIncidentDetail['investigation'] | undefined, tr: Tr): string | null {
  if (!investigation?.alerts_since) return null
  return tr('alertIncidents.alertsSince', 'Not covered: {{count}} of these alerts came after this investigation started ({{when}}).', {
    count: investigation.alerts_since, when: investigation.started_at ? formatTime(investigation.started_at) : '-',
  })
}

// The ids of the other open incidents a given incident can be merged into (the same cluster is the list's own).
export function mergeTargets(items: AlertIncidentSummary[], id: string): AlertIncidentSummary[] {
  return items.filter((i) => i.id !== id && i.state === 'open')
}
