import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Download, History, Loader2, RefreshCw, ShieldCheck, X } from 'lucide-react'

import CustomDropdown from '@/components/CustomDropdown'
import { ListPager } from '@/components/ListPager'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePermission } from '@/hooks/usePermission'
import { api, clustersApi } from '@/services/api'
import type { HygieneFinding, HygieneReport, HygieneReview, HygieneSeverity } from '@/services/api/hygiene'
import { getCurrentClusterID } from '@/services/clusterRef'
import { formatWhen } from './accessRequestFormat'
import { readsHygiene } from '@/utils/adminAccess'
import { hygieneFindingTarget } from '@/utils/detailTargets'
import { utcTitle } from '@/utils/time'
import { failureText } from '@/utils/failureText'
import { failureFields } from '@/utils/aiContext/readFailure'
import { keepSameRead } from '@/utils/keepSameRead'
import { answerPageSize, serverPageRead } from '@/utils/fitServerPage'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { ActionFailure } from '@/components/ActionFailure'
import { useDownload } from '@/hooks/useDownload'
import { openOnPress } from '@/components/openOnPress'

// Cluster → Cluster hygiene: configuration risks of one cluster (Pod Security
// Standards, image tags, resources, namespace policy, service account tokens,
// RBAC, TLS expiry) read as the signed-in user, with CSV/JSON export and the
// monthly sign-off. A past sign-off opens as the report it stored. Reading goes
// with the cluster's own key (utils/adminAccess readsHygiene); the export and the
// sign-off are all-cluster keys.

type Tab = 'findings' | 'checks' | 'history'
type SeverityFilter = 'all' | HygieneSeverity | 'exempt'

const SEVERITY_TONE: Record<HygieneSeverity, string> = {
  critical: 'bg-red-500/20 text-red-300',
  warning: 'bg-yellow-500/20 text-yellow-300',
  info: 'bg-primary-500/20 text-primary-300',
}

type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

// The server sends a finding's sentence as a catalog key and values (its `message` stays English for the CSV
// and sign-off snapshots); a snapshot from before the keys shows the English text.
function findingText(tr: Tr, f: HygieneFinding): string {
  if (!f.message_key) return f.message
  const text = tr(`clusterHygiene.message.${f.message_key}`, f.message, f.message_args)
  return f.exempt_no_reason
    ? `${text} ${tr('clusterHygiene.exemptNoReason', '(kubeast.io/hygiene-exempt without kubeast.io/hygiene-exempt-reason)')}`
    : text
}

const FINDING_COLUMNS = 5
const HISTORY_COLUMNS = 5

export default function ClusterHygiene() {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const { open: openDetail } = useResourceDetail()
  // the first row on screen of each list: a new rows per page (Fit or a choice) shows the page that holds it
  const [findingsFirst, setFindingsFirst] = useState(0)
  const [historyFirst, setHistoryFirst] = useState(0)
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()
  const [cluster, setCluster] = useState('')
  const [tab, setTab] = useState<Tab>('findings')
  const [severity, setSeverity] = useState<SeverityFilter>('all')
  const [check, setCheck] = useState('all')
  const [search, setSearch] = useState('')
  const [note, setNote] = useState('')
  const [signing, setSigning] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [viewId, setViewId] = useState<string | null>(null)

  // without the full cluster list (admin.clusters.list), the clusters the reader reaches; of those, the ones whose
  // report this user may read
  const { has, namespacesOn } = usePermission()
  const everyCluster = has('admin.clusters.list')
  const canExport = has('admin.hygiene.export')
  const canSignoff = has('admin.hygiene.signoff')
  const { data: reachable = [] } = useQuery({ queryKey: ['clusters', 'all', everyCluster], queryFn: () => clustersApi.listClusters(!everyCluster) })
  const clusters = reachable.filter((c) => readsHygiene(has, namespacesOn(c.id), c.id))
  const clusterIds = clusters.map((c) => c.id).join(',')
  useEffect(() => {
    if (cluster || !clusterIds) return
    const ids = clusterIds.split(',')
    const current = getCurrentClusterID()
    setCluster(ids.includes(current) ? current : ids[0])
  }, [clusterIds, cluster])

  const { data: live, isLoading, isFetching, refetch, error: reportError, errorUpdatedAt: reportErrorAt } = useQuery({
    queryKey: ['hygiene', cluster, 'report'],
    queryFn: () => api.getHygiene(cluster),
    enabled: !!cluster,
    retry: false,
  })
  // Past sign-offs, a page at a time from the server (it keeps every one; X-Kubeast-Total counts them). The rows on
  // screen stay while another page or page size loads, never another cluster's; the pager is the answer's.
  const [historyRowsIn, setHistoryRowsIn] = useState(false)
  const historyTable = useAdaptiveTable({ rowHeight: 37, recalculationKey: `${tab}:${historyRowsIn}` })
  const historyPage = Math.floor(historyFirst / historyTable.rowsPerPage) + 1
  // with Fit the first page is one block cut at the rows that fit (utils/fitServerPage), so a count that wavers asks no new read
  const historyRead = serverPageRead(historyPage, historyTable.rowsPerPage, historyTable.fit)
  const historyKey = ['hygiene', cluster, 'history', historyPage, historyRead]
  const { data: historyAnswer, isLoading: historyLoading, error: historyError, errorUpdatedAt: historyErrorAt } = useQuery({
    queryKey: historyKey,
    queryFn: async () => ({
      ...(await api.listHygieneReviews(cluster, historyRead)),
      page: historyPage, limit: historyRead.limit,
    }),
    enabled: !!cluster && (tab === 'history' || !!viewId),
    placeholderData: keepSameRead(historyKey, [3, 4]),
  })
  const historyTotal = historyAnswer?.total ?? 0
  const historyShownPage = historyAnswer?.page ?? historyPage
  // the answer's page size: a first-page block is cut at the rows that fit now
  const historyLimit = historyAnswer ? answerPageSize({ offset: (historyAnswer.page - 1) * historyAnswer.limit, limit: historyAnswer.limit }, historyTable.rowsPerPage) : historyTable.rowsPerPage
  const history = (historyAnswer?.items ?? []).slice(0, historyLimit)
  const historyHasRows = history.length > 0
  useEffect(() => { if (historyHasRows) setHistoryRowsIn(true) }, [historyHasRows])
  const { data: viewed, error: viewedError } = useQuery({
    queryKey: ['hygiene', cluster, 'snapshot', viewId],
    queryFn: () => api.getHygieneSnapshot(cluster, viewId as string),
    enabled: !!cluster && !!viewId,
  })
  const signoff = useMutation({
    mutationFn: () => api.signoffHygiene(cluster, note),
    onSuccess: (rev: HygieneReview) => {
      setNote('')
      setError(null)
      setSigning(false)
      setMessage(tr('clusterHygiene.signoff.saved', 'Signed off at {{when}}.', { when: formatWhen(rev.reviewed_at) }))
      // the newest sign-off is the first of Past sign-offs
      setHistoryFirst(0)
      queryClient.invalidateQueries({ queryKey: ['hygiene', cluster] })
    },
    onError: (err: any) => setError(failureText(err)),
  })

  const report: HygieneReport | undefined = viewId ? viewed?.snapshot?.report : live?.report
  const checkTitle = (id: string) => tr(`clusterHygiene.checks.${id}`, id)
  const severityLabel = (s: HygieneSeverity) => tr(`clusterHygiene.severity.${s}`, s)

  // the rows under the severity filter and the search; the check filter picks from them
  const matching = useMemo(() => {
    if (!report) return []
    const q = search.trim().toLowerCase()
    const label: Tr = (key, fallback, opts) => t(key, { defaultValue: fallback, ...opts })
    return report.findings.filter((f: HygieneFinding) => {
      if (severity === 'exempt' ? !f.exempt : severity !== 'all' && (f.exempt || f.severity !== severity)) return false
      if (!q) return true
      return [f.namespace, f.kind, f.name, f.container, f.message, findingText(label, f), f.exempt_reason].join(' ').toLowerCase().includes(q)
    })
  }, [report, severity, search, t])
  const findings = useMemo(() => (check === 'all' ? matching : matching.filter((f) => f.check === check)), [matching, check])
  // a check's "(N)" is the rows picking it lists
  const perCheck = useMemo(() => {
    const n: Record<string, number> = {}
    for (const f of matching) n[f.check] = (n[f.check] ?? 0) + 1
    return n
  }, [matching])
  // Findings fit the screen (a report holds up to 5000)
  const findingsTable = useAdaptiveTable({ rowHeight: 41, recalculationKey: `${tab}:${findings.length}` })
  const findingsPerPage = findingsTable.rowsPerPage
  const totalPages = Math.max(1, Math.ceil(findings.length / findingsPerPage))
  useEffect(() => setFindingsFirst(0), [report, severity, check, search])
  const page = Math.min(Math.floor(findingsFirst / findingsPerPage) + 1, totalPages)
  const pagedFindings = findings.slice((page - 1) * findingsPerPage, page * findingsPerPage)
  // A finding opens its object in the drawer, which reads the selected cluster: only while this page shows that
  // cluster's report. "API" findings name an API version, not an object.
  const openFinding = (f: HygieneFinding) => {
    const target = cluster === currentCluster ? hygieneFindingTarget(f) : null
    return target ? () => openDetail(target) : null
  }

  const { start: startDownload, busy: downloading, failure: downloadFailure } = useDownload()
  const download = (format: 'csv' | 'json') => void startDownload(format, api.hygieneExportUrl(cluster, format), `hygiene-${cluster}.${format}`)

  const clusterOptions = clusters.map((c) => ({ value: c.id, label: c.display_name || c.id, testId: `hygiene-cluster-opt-${c.id}` }))
  const severityOptions = (['all', 'critical', 'warning', 'info', 'exempt'] as SeverityFilter[]).map((s) => ({
    value: s,
    label: s === 'all' ? tr('clusterHygiene.filter.allSeverities', 'All severities') : s === 'exempt' ? tr('clusterHygiene.exempt', 'Exempt') : severityLabel(s),
  }))
  const checkOptions = [
    { value: 'all', label: tr('clusterHygiene.filter.allChecks', 'All checks') },
    ...(report?.checks ?? []).map((c) => ({ value: c.id, label: `${checkTitle(c.id)} (${perCheck[c.id] ?? 0})` })),
  ]
  const counts = report?.counts
  // every finding the scan found; the report lists at most 5000 of them
  const total = counts ? counts.critical + counts.warning + counts.info + counts.exempt : 0

  // Before a report: the first scan (or a sign-off's stored report) still coming reads "Scanning..." where the findings
  // go, and a scan that failed reads its reason above them; the layer says the same, with no count.
  const scanning = !report && (isLoading || (!!viewId && !viewed && !viewedError))
  const scanFailed = !report && !scanning ? (viewId ? viewedError : reportError) ?? null : null
  // who signed off and the sign-off notes stay out (people's names, free text)
  useAIContext(scanning ? {
    summary: `cluster hygiene check — ${cluster}${viewId ? ' (report as of the last review)' : ''}: scanning...`,
    data: { cluster, tab, viewing_snapshot: !!viewId, scanning: true },
  } : scanFailed ? {
    summary: `cluster hygiene check — ${cluster}: ${failureText(scanFailed)}`,
    data: { cluster, tab, ...failureFields('report', scanFailed) },
  } : report ? {
    summary: `cluster hygiene check — ${cluster}${viewId ? ' (report as of the last review)' : ''}: critical ${report.counts.critical}, warning ${report.counts.warning}, info ${report.counts.info}, exempt ${report.counts.exempt}`,
    data: {
      cluster, tab, viewing_snapshot: !!viewId, generated_at: report.generated_at,
      server_version: report.server_version, target_version: report.target_version,
      next_due: live?.next_due, due: live?.due, last_reviewed_at: live?.last_review?.reviewed_at,
      // Past sign-offs: the page on screen, and how many the cluster has
      reviewed_at: tab === 'history' && !(historyError && !historyHasRows) ? history.map((r) => r.reviewed_at) : undefined,
      // the list is the screen's failure when it has no row and an error (a list read as empty and not read again too)
      ...(tab === 'history' && historyError ? failureFields('history', historyError) : {}),
      sign_offs_total: tab === 'history' && historyAnswer && !(historyError && !historyHasRows) ? historyTotal : undefined,
      sign_offs_page: tab === 'history' && historyAnswer && !(historyError && !historyHasRows) ? historyShownPage : undefined,
      checks: report.checks.map((c) => ({ id: c.id, severity: c.severity, findings: c.findings, exempt: c.exempt, severities: c.severities })),
      findings_total: total, listed_findings: report.findings.length, truncated: report.truncated || undefined,
      filters: { severity, check, search: search || undefined },
      findings: findings.slice(0, 30).map((f) => ({
        check: f.check, severity: f.severity, kind: f.kind, api_version: f.api_version, namespace: f.namespace, name: f.name, container: f.container,
        message: f.message, exempt: f.exempt, exempt_reason: f.exempt_reason,
      })),
    },
  } : null, [scanning, scanFailed, historyError, historyHasRows, report, cluster, viewId, tab, live, history, historyAnswer, historyTotal, historyShownPage, severity, check, search, findings, total])

  // the sign-off window says what it is for, not its note
  const signWindow = signing && !viewId && canSignoff
  useAIContext(signWindow ? {
    source: 'HygieneSignoffWindow',
    summary: `sign-off window — cluster hygiene check ${cluster}`,
    data: { action: 'sign off', cluster, error: error ?? undefined },
  } : null, [signWindow, cluster, error])

  const tabClass = (active: boolean) =>
    `rounded-lg px-3 py-1.5 text-sm flex items-center gap-1 ${active ? 'bg-primary-600 text-white' : 'bg-slate-700 hover:bg-slate-600 text-slate-200'}`
  const badge = (f: { severity: HygieneSeverity; exempt?: boolean }, count?: number) => (
    <span className={`inline-flex rounded-sm px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${f.exempt ? 'bg-slate-700 text-slate-300' : SEVERITY_TONE[f.severity]}`}>
      {f.exempt ? tr('clusterHygiene.exempt', 'Exempt') : severityLabel(f.severity)}{count !== undefined ? ` ${count}` : ''}
    </span>
  )
  // a check's severity, or the severities its findings have when one is not the check's (an expired certificate
  // is critical), each with its count as the cards count them
  const checkSeverity = (c: HygieneReport['checks'][number]) => {
    const found = (['critical', 'warning', 'info'] as const).filter((s) => (c.severities?.[s] ?? 0) > 0)
    if (found.length === 0 || (found.length === 1 && found[0] === c.severity)) return badge({ severity: c.severity })
    return <span className="inline-flex flex-wrap gap-1">{found.map((s) => <span key={s}>{badge({ severity: s }, c.severities?.[s])}</span>)}</span>
  }

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-start gap-4 shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-slate-400" />
            <h1 className="text-3xl font-semibold text-ink">{tr('clusterHygiene.title', 'Cluster Hygiene')}</h1>
          </div>
          <p className="text-slate-400 text-sm mt-1">
            {tr('clusterHygiene.subtitle', 'Configuration risks read from the cluster as you: Pod Security Standards, image tags, resources, namespace policy, ServiceAccount tokens, RBAC, TLS expiry and readiness for the next Kubernetes minor. Review, export, sign off.')}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-56">
            <label className="block text-xs font-semibold text-slate-400 mb-1">{tr('clusterHygiene.cluster', 'Cluster')}</label>
            <CustomDropdown
              options={clusterOptions}
              value={cluster}
              onChange={(v) => { setCluster(v); setViewId(null); setMessage(null); setHistoryFirst(0) }}
              testId="hygiene-cluster"
            />
          </div>
          <button
            onClick={() => refetch()}
            disabled={isFetching || !!viewId || !cluster}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isFetching ? 'animate-spin' : ''}`} />
            {tr('clusterHygiene.refresh', 'Scan again')}
          </button>
        </div>
      </div>

      {viewId && viewed && (
        <div className="shrink-0 rounded-lg border border-primary-500/40 bg-primary-500/10 p-3 text-sm text-primary-200 flex items-center justify-between gap-3" data-testid="hygiene-snapshot-banner">
          <span>
            <History className="inline w-4 h-4 mr-1" />
            {tr('clusterHygiene.snapshot.viewing', 'Viewing the report as signed off on {{when}} by {{who}}.', { when: formatWhen(viewed.reviewed_at), who: viewed.reviewed_by_email })}
            {viewed.note && <span className="text-primary-300"> · {viewed.note}</span>}
          </span>
          <button onClick={() => setViewId(null)} className="rounded-sm bg-slate-700 hover:bg-slate-600 px-2 py-1 text-xs text-ink flex items-center gap-1 hit-area-40">
            <X className="w-3 h-3" /> {tr('clusterHygiene.snapshot.back', 'Back to now')}
          </button>
        </div>
      )}

      {(viewId ? viewedError : reportError) && !report && (
        <div className="shrink-0 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200" data-testid="hygiene-error">
          {failureText(viewId ? viewedError : reportError)}
          {viewId && (
            <button onClick={() => setViewId(null)} className="ml-3 rounded-sm bg-slate-700 hover:bg-slate-600 px-2 py-1 text-xs text-ink hit-area-40" data-testid="hygiene-snapshot-back">
              {tr('clusterHygiene.snapshot.back', 'Back to now')}
            </button>
          )}
        </div>
      )}
      {/* a Refresh that failed while a report is on screen: that report is the one before */}
      <RefreshFailure failure={!viewId && live ? failureOf(reportError, reportErrorAt) : null} />

      {counts && (
        <div className="shrink-0 grid grid-cols-2 md:grid-cols-4 gap-3" data-testid="hygiene-summary">
          {(['critical', 'warning', 'info', 'exempt'] as const).map((key) => (
            <button
              key={key}
              onClick={() => { setTab('findings'); setSeverity(key) }}
              className="text-left rounded-lg bg-slate-800/50 border border-slate-700 p-3 hover:border-slate-500"
              data-testid={`hygiene-card-${key}`}
            >
              <div className="text-xs text-slate-400">{key === 'exempt' ? tr('clusterHygiene.exempt', 'Exempt') : severityLabel(key)}</div>
              <div className={`text-2xl font-semibold ${key === 'critical' && counts[key] > 0 ? 'text-red-300' : key === 'warning' && counts[key] > 0 ? 'text-yellow-300' : 'text-ink'}`}>{counts[key]}</div>
            </button>
          ))}
        </div>
      )}

      {report && (
        <div className="shrink-0 rounded-lg bg-slate-800/50 border border-slate-700 p-3 text-sm flex flex-wrap items-center gap-x-6 gap-y-1" data-testid="hygiene-last-review">
          {!viewId && live && (
            <>
              <span className="text-slate-300">
                {live.last_review
                  ? tr('clusterHygiene.lastReview', 'Last sign-off {{when}} by {{who}}', { when: formatWhen(live.last_review.reviewed_at), who: live.last_review.reviewed_by_email })
                  : tr('clusterHygiene.noReview', 'Not signed off yet')}
              </span>
              <span className={live.due ? 'text-red-300 font-medium' : 'text-slate-300'}>
                {live.next_due
                  ? tr(live.due ? 'clusterHygiene.overdue' : 'clusterHygiene.nextDue', live.due ? 'Overdue since {{when}}' : 'Next due {{when}}', { when: formatWhen(live.next_due) })
                  : tr('clusterHygiene.intervalHint', 'A sign-off is due every {{days}} days.', { days: live.interval_days })}
                {live.due && live.next_due && <AlertTriangle className="inline w-4 h-4 ml-1" />}
              </span>
            </>
          )}
          <span className="text-slate-500">
            {tr('clusterHygiene.generatedAt', 'Scanned {{when}}; not checked: {{namespaces}}.', {
              when: formatWhen(report.generated_at),
              namespaces: report.excluded_namespaces.length ? report.excluded_namespaces.join(', ') : '-',
            })}
          </span>
          {report.target_version && (
            <span className="text-slate-400" data-testid="hygiene-target">
              {tr('clusterHygiene.target', 'Upgrade checks target {{target}} (server {{server}})', { target: report.target_version, server: report.server_version })}
            </span>
          )}
        </div>
      )}

      {report && report.collectors.length > 0 && (
        <div className="shrink-0 rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-3 text-sm text-yellow-200" data-testid="hygiene-collectors">
          <div className="font-medium mb-1">{tr('clusterHygiene.collectors', 'Could not read these lists, so their checks were skipped:')}</div>
          <ul className="list-disc pl-5 space-y-0.5">
            {report.collectors.map((c) => <li key={c.what}><span className="font-mono">{c.what}</span> — {c.error}</li>)}
          </ul>
        </div>
      )}

      <div className="shrink-0 flex flex-wrap items-center gap-2">
        <button onClick={() => setTab('findings')} className={tabClass(tab === 'findings')} data-testid="hygiene-tab-findings">
          {tr('clusterHygiene.tab.findings', 'Findings')} {report ? <span className="text-xs">({total})</span> : null}
        </button>
        <button onClick={() => setTab('checks')} className={tabClass(tab === 'checks')} data-testid="hygiene-tab-checks">
          {tr('clusterHygiene.tab.checks', 'Checks')}
        </button>
        <button onClick={() => setTab('history')} className={tabClass(tab === 'history')} data-testid="hygiene-tab-history">
          <History className="w-4 h-4" /> {tr('clusterHygiene.tab.history', 'Past sign-offs')}
        </button>
        {(message || (!viewId && (canExport || canSignoff))) && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {message && <span className="text-sm text-green-300" data-testid="hygiene-signoff-message">{message}</span>}
            {!viewId && canExport && (
              <>
                {(['csv', 'json'] as const).map((format) => (
                  <button key={format} onClick={() => download(format)} disabled={!live || !!downloading} data-testid={`hygiene-export-${format}`}
                    className="btn btn-primary flex items-center gap-2 disabled:opacity-50">
                    {downloading === format ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                    {downloading === format ? tr('common.downloading', 'Downloading...') : format.toUpperCase()}
                  </button>
                ))}
              </>
            )}
            {/* the sign-off is a window, so the findings keep the screen's height */}
            {!viewId && canSignoff && (
              <button onClick={() => { setError(null); setSigning(true) }} disabled={!live} data-testid="hygiene-signoff-open"
                className="btn btn-primary flex items-center gap-2 disabled:opacity-50">
                <ShieldCheck className="w-4 h-4" /> {tr('clusterHygiene.signoff.button', 'Sign off')}
              </button>
            )}
          </div>
        )}
      </div>

      <ActionFailure error={downloadFailure?.error} action="download" testId="hygiene-export-failed" className="shrink-0" />

      {tab === 'findings' && (
        <>
          <div className="shrink-0 flex flex-wrap items-end gap-2">
            <div className="min-w-44">
              <CustomDropdown options={severityOptions} value={severity} onChange={(v) => setSeverity(v as SeverityFilter)} testId="hygiene-filter-severity" />
            </div>
            <div className="w-72">
              <CustomDropdown options={checkOptions} value={check} onChange={setCheck} testId="hygiene-filter-check" />
            </div>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr('clusterHygiene.search', 'Search Namespace, name, message, kind, container, exemption reason...')}
              className="h-10 px-3 bg-slate-900 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 text-sm flex-1 min-w-48"
            />
          </div>
          {report?.truncated && (
            <div className="shrink-0 rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-3 text-sm text-yellow-200" data-testid="hygiene-truncated">
              {tr('clusterHygiene.truncated', 'Only the {{shown}} most severe of the {{total}} findings are listed; the cards and the Checks tab count all of them.', { shown: report.findings.length, total })}
            </div>
          )}
          <div ref={findingsTable.containerRef} className="flex-1 min-h-0 flex flex-col rounded-lg bg-slate-800/50 border border-slate-700">
            <div ref={findingsTable.bodyRef} className="overflow-x-auto flex-1 min-h-0">
              <table className="min-w-full text-sm" data-testid="hygiene-findings-table">
                <thead ref={findingsTable.theadRef} className="text-slate-400">
                  <tr className="whitespace-nowrap">
                    <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.severity', 'Severity')}</th>
                    <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.check', 'Check')}</th>
                    <th className="px-3 py-2 text-left">Namespace</th>
                    <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.object', 'Object')}</th>
                    <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.message', 'Details')}</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading || (viewId && !viewed && !viewedError) ? (
                    <tr>
                      <td colSpan={FINDING_COLUMNS} className="p-6 text-slate-400">
                        <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> {tr('clusterHygiene.scanning', 'Scanning...')}</span>
                      </td>
                    </tr>
                  ) : findings.length === 0 && scanFailed ? null : findings.length === 0 ? (
                    <tr><td colSpan={FINDING_COLUMNS} className="p-6 text-slate-400" data-testid="hygiene-empty">
                      {/* a report with findings that the filters or the search leave none of is not a clean report */}
                      {(report?.findings.length ?? 0) > 0
                        ? t('common.noSearchResults', { defaultValue: 'No results found.' })
                        : tr('clusterHygiene.empty', 'Nothing to show.')}
                    </td></tr>
                  ) : pagedFindings.map((f, i) => {
                    const onOpen = openFinding(f)
                    return (
                    <tr
                      key={`${f.check}-${f.kind}-${f.namespace}-${f.name}-${f.container}-${i}`}
                      ref={i === 0 ? findingsTable.firstRowRef : undefined}
                      {...(onOpen ? openOnPress(onOpen) : {})}
                      data-openable={onOpen ? 'true' : 'false'}
                      className={`border-t border-slate-700/60 text-slate-300 align-top ${onOpen ? 'cursor-pointer hover:bg-slate-700/30' : ''}`}
                      data-testid="hygiene-finding-row"
                    >
                      <td className="px-3 py-2">{badge(f)}</td>
                      <td className="px-3 py-2">{checkTitle(f.check)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{f.namespace || '-'}</td>
                      <td className="px-3 py-2">
                        <span className="text-ink">{f.kind}/<wbr />{f.name}</span>
                        {f.container && <span className="text-slate-400"> · {f.container}</span>}
                        {f.pods && f.pods > 1 ? <span className="text-slate-500"> · {tr('clusterHygiene.pods', '{{count}} Pods', { count: f.pods })}</span> : null}
                      </td>
                      <td className="px-3 py-2">
                        <span className="block min-w-[200px] [overflow-wrap:anywhere]">{findingText(tr, f)}</span>
                        {f.exempt && f.exempt_reason && <div className="text-xs text-slate-400 mt-0.5">{tr('clusterHygiene.exemptReason', 'Exempt: {{reason}}', { reason: f.exempt_reason })}</div>}
                      </td>
                    </tr>
                    )
                  })}
                </tbody>
                <AdaptiveTableFillerRows count={findingsPerPage - pagedFindings.length} columnCount={FINDING_COLUMNS} cellClassName="py-2" />
              </table>
            </div>
            <ListPager
              columnsId="admin/cluster-hygiene#findings"
              currentPage={page}
              totalPages={totalPages}
              total={findings.length}
              rowsPerPage={findingsPerPage}
              onPageChange={(p) => setFindingsFirst((p - 1) * findingsPerPage)}
              testId="hygiene-pager"
            />
          </div>
        </>
      )}

      {tab === 'checks' && report && (
        <div className="flex-1 min-h-0 overflow-auto rounded-lg bg-slate-800/50 border border-slate-700">
          <table className="min-w-full text-sm" data-testid="hygiene-checks-table" data-list-bounded="check catalog">
            <thead className="text-slate-400">
              <tr className="whitespace-nowrap">
                <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.check', 'Check')}</th>
                <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.severity', 'Severity')}</th>
                <th className="px-3 py-2 text-right">{tr('clusterHygiene.col.findings', 'Findings')}</th>
                <th className="px-3 py-2 text-right">{tr('clusterHygiene.exempt', 'Exempt')}</th>
                <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.refs', 'Basis')}</th>
              </tr>
            </thead>
            <tbody>
              {report.checks.map((c) => (
                <tr key={c.id} className={`border-t border-slate-700/60 ${c.applies === false ? 'text-slate-500' : 'text-slate-300'}`} data-testid="hygiene-check-row" data-applies={c.applies === false ? 'false' : 'true'}>
                  <td className="px-3 py-2">
                    <button onClick={() => { setCheck(c.id); setSeverity('all'); setTab('findings') }} className={`${c.applies === false ? 'text-slate-400' : 'text-ink'} hover:text-primary-300 text-left`}>{checkTitle(c.id)}</button>
                    <div className="text-[11px] font-mono text-slate-500">
                      {c.id}
                      {c.applies === false && c.since ? <span className="ml-2 font-sans">{tr('clusterHygiene.fromTarget', 'from target v1.{{since}}', { since: c.since })}</span> : null}
                    </div>
                  </td>
                  <td className="px-3 py-2">{checkSeverity(c)}</td>
                  <td className="px-3 py-2 text-right">{c.findings}</td>
                  <td className="px-3 py-2 text-right">{c.exempt}</td>
                  <td className="px-3 py-2 text-xs text-slate-400">{c.refs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'history' && (
        <div ref={historyTable.containerRef} className="flex-1 min-h-0 flex flex-col rounded-lg bg-slate-800/50 border border-slate-700">
          {historyError && historyHasRows && <RefreshFailure failure={failureOf(historyError, historyErrorAt)} className="px-3 pt-2" />}
          <div ref={historyTable.bodyRef} className="overflow-x-auto flex-1 min-h-0">
            <table className="min-w-full text-sm" data-testid="hygiene-history-table">
              <thead ref={historyTable.theadRef} className="text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.reviewedAt', 'Signed off')}</th>
                  <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.reviewedBy', 'By')}</th>
                  <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.note', 'Note')}</th>
                  <th className="px-3 py-2 text-left">{tr('clusterHygiene.col.counts', 'Critical / warning / info / exempt')}</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {historyLoading ? (
                  <tr>
                    <td colSpan={HISTORY_COLUMNS} className="p-6 text-slate-400">
                      <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> {tr('clusterHygiene.loading', 'Loading...')}</span>
                    </td>
                  </tr>
                ) : history.length === 0 ? (
                  <tr><td colSpan={HISTORY_COLUMNS} className="p-6 text-slate-400" data-testid={historyError ? 'hygiene-history-error' : undefined}>
                    {historyError ? failureText(historyError) : tr('clusterHygiene.noHistory', 'This cluster has not been signed off yet.')}
                  </td></tr>
                ) : history.map((h, i) => (
                  <tr key={h.id} ref={i === 0 ? historyTable.firstRowRef : undefined} className="border-t border-slate-700/60 text-slate-300" data-testid="hygiene-history-row">
                    <td className="px-3 py-2 whitespace-nowrap text-ink" title={utcTitle(h.reviewed_at)}>{formatWhen(h.reviewed_at)}</td>
                    <td className="px-3 py-2">{h.reviewed_by_email}</td>
                    <td className="px-3 py-2">{h.note || '-'}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{h.counts?.critical ?? '-'} / {h.counts?.warning ?? '-'} / {h.counts?.info ?? '-'} / {h.counts?.exempt ?? '-'}</td>
                    <td className="px-3 py-2 text-right">
                      <button onClick={() => { setViewId(h.id); setTab('findings') }} className="rounded-sm bg-slate-700 hover:bg-slate-600 px-2 py-1 text-xs text-ink">
                        {tr('clusterHygiene.open', 'Open')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <AdaptiveTableFillerRows count={historyTable.rowsPerPage - history.length} columnCount={HISTORY_COLUMNS} cellClassName="py-2" />
            </table>
          </div>
          <ListPager
            columnsId="admin/cluster-hygiene#history"
            currentPage={historyShownPage}
            totalPages={Math.max(1, Math.ceil(historyTotal / historyLimit))}
            total={historyTotal}
            rowsPerPage={historyLimit}
            onPageChange={(p) => setHistoryFirst((p - 1) * historyLimit)}
            testId="hygiene-history-pager"
          />
        </div>
      )}

      {signWindow && (
        <ModalFrame
          size="md"
          title={tr('clusterHygiene.signoff.title', 'Sign off this cluster')}
          subtitle={tr('clusterHygiene.signoff.hint', 'Stores the report as it stands with your name, the time and your note. Fix or exempt findings first (annotations kubeast.io/hygiene-exempt and kubeast.io/hygiene-exempt-reason).')}
          onClose={() => setSigning(false)}
          busy={signoff.isPending}
          testId="hygiene-signoff-panel"
          footerStart={error ? <span className="text-red-300">{error}</span> : undefined}
          footer={
            <>
              <button type="button" onClick={() => setSigning(false)} disabled={signoff.isPending} className={modalButton.cancel}>
                {tr('common.cancel', 'Cancel')}
              </button>
              <button type="button" onClick={() => signoff.mutate()} disabled={signoff.isPending || !live} data-testid="hygiene-signoff" className={modalButton.primary}>
                {signoff.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                {tr('clusterHygiene.signoff.button', 'Sign off')}
              </button>
            </>
          }
        >
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={2000}
            rows={4}
            placeholder={tr('clusterHygiene.signoff.notePlaceholder', 'Findings and actions taken (optional)')}
            data-testid="hygiene-signoff-note"
            className="w-full px-3 py-2 bg-slate-900 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 text-sm"
          />
        </ModalFrame>
      )}
    </div>
  )
}
