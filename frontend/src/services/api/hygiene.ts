import { client } from './client'
import { totalHeader } from './access_requests'

// Cluster hygiene report (k8s-service /api/v1/hygiene, gateway /api/v1/cluster/hygiene).
// Every call names its cluster explicitly: the page picks one, not the header selector.

export type HygieneSeverity = 'critical' | 'warning' | 'info'

export interface HygieneConfig {
  enabled: boolean
  interval_days: number
}

export interface HygieneCheck {
  id: string
  severity: HygieneSeverity
  refs: string
  findings: number
  exempt: number
  // the findings (not exempt) by their own severity, which can be above the check's (an expired certificate)
  severities?: Partial<Record<HygieneSeverity, number>>
  // upgrade checks: the target minor the check starts at, and whether it ran for this report's target
  since?: number
  applies: boolean
  // a list the check reads was not read: its 0 is not "none found"
  not_read?: boolean
}

export interface HygieneFinding {
  check: string
  severity: HygieneSeverity
  kind: string
  // a pod finding's owner's apiVersion
  api_version?: string
  namespace?: string
  name: string
  container?: string
  pods?: number
  // English text (CSV, sign-off snapshots); the screen uses the catalog key and values when present
  message: string
  message_key?: string
  message_args?: Record<string, string>
  exempt?: boolean
  exempt_reason?: string
  exempt_no_reason?: boolean
}

export interface HygieneCounts {
  critical: number
  warning: number
  info: number
  exempt: number
  // set where a check that gives the count did not read all of its lists: 1 others of its checks did (at least this
  // many), 2 none did
  critical_not_read?: number
  warning_not_read?: number
  info_not_read?: number
  exempt_not_read?: number
}

export interface HygieneReport {
  generated_at: string
  // the API server's version and the upgrade target (its next minor) the upgrade checks judged against
  server_version?: string
  target_version?: string
  excluded_namespaces: string[]
  counts: HygieneCounts
  checks: HygieneCheck[]
  findings: HygieneFinding[]
  collectors: { what: string; error: string }[]
  truncated?: boolean
}

export interface HygieneReview {
  id: string
  cluster: string
  reviewed_by_email: string
  reviewed_at: string
  note: string
  counts: HygieneCounts
  snapshot?: { cluster: string; report: HygieneReport }
}

export interface HygieneResponse {
  cluster: string
  interval_days: number
  last_review: HygieneReview | null
  next_due: string | null
  // null with last_review_unread: the past sign-offs could not be read
  due: boolean | null
  last_review_unread?: boolean
  report: HygieneReport
}

// Servers up to 0.9.1 send null for a report with no finding, and sign-offs stored then keep it.
const listed = (report: HygieneReport): HygieneReport => ({
  ...report,
  excluded_namespaces: report.excluded_namespaces ?? [],
  checks: report.checks ?? [],
  findings: report.findings ?? [],
  collectors: report.collectors ?? [],
})

export const hygieneApi = {
  getHygieneConfig: async (): Promise<HygieneConfig> => {
    const { data } = await client.get('/cluster/hygiene/config')
    return { enabled: !!data?.enabled, interval_days: Number(data?.interval_days) || 0 }
  },

  getHygiene: async (cluster: string): Promise<HygieneResponse> => {
    const { data } = await client.get('/cluster/hygiene', { params: { cluster } })
    return { ...data, report: listed(data.report) }
  },

  // Taken with the session cookie (hooks/useDownload), so a refusal says why on the page; the server names the file.
  hygieneExportUrl: (cluster: string, format: 'csv' | 'json'): string =>
    `/api/v1/cluster/hygiene?${new URLSearchParams({ cluster, format }).toString()}`,

  signoffHygiene: async (cluster: string, note: string): Promise<HygieneReview> => {
    const { data } = await client.post('/cluster/hygiene/signoff', { note }, { params: { cluster } })
    return data
  },

  // One page of a cluster's sign-offs, newest first, and how many it has (X-Kubeast-Total).
  listHygieneReviews: async (cluster: string, page: { limit: number; offset: number }): Promise<{ items: HygieneReview[]; total: number }> => {
    const { data, headers } = await client.get('/cluster/hygiene/history', { params: { cluster, ...page } })
    if (!Array.isArray(data)) throw new Error('Invalid hygiene history response')
    return { items: data, total: totalHeader(headers) }
  },

  getHygieneSnapshot: async (cluster: string, id: string): Promise<HygieneReview> => {
    const { data } = await client.get(`/cluster/hygiene/snapshot/${encodeURIComponent(id)}`, { params: { cluster } })
    return data.snapshot ? { ...data, snapshot: { ...data.snapshot, report: listed(data.snapshot.report) } } : data
  },
}
