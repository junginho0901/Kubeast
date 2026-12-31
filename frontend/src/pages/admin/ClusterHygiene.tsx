import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Download, History, RefreshCw, ShieldCheck, X } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Dialog } from '@/components/ui/Dialog'
import { Field } from '@/components/ui/Field'
import { LinkButton } from '@/components/ui/LinkButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { ResultSection } from '@/components/ui/ResultSection'
import Select from '@/components/ui/Select'
import { Stat } from '@/components/ui/Stat'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { Textarea, TextField } from '@/components/ui/TextField'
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
import { ListReadFailure } from '@/components/resource-detail/DescribeFailure'
import { failureFields } from '@/utils/aiContext/readFailure'
import { keepSameRead } from '@/utils/keepSameRead'
import { answerPageSize, serverPageRead } from '@/utils/fitServerPage'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { ActionFailure } from '@/components/ActionFailure'
import { useDownload } from '@/hooks/useDownload'
import { openOnPress } from '@/components/openOnPress'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'

// Cluster → Cluster hygiene: configuration risks of one cluster (Pod Security
// Standards, image tags, resources, namespace policy, service account tokens,
// RBAC, TLS expiry) read as the signed-in user, with CSV/JSON export and the
// monthly sign-off. A past sign-off opens as the report it stored. Reading goes
// with the cluster's own key (utils/adminAccess readsHygiene); the export and the
// sign-off are all-cluster keys.

type Tab = 'findings' | 'checks' | 'history'

// the unread lists named before the person asks for all of them
const UNREAD_SHOWN = 3
type SeverityFilter = 'all' | HygieneSeverity | 'exempt'

const SEVERITY_TONE: Record<HygieneSeverity, Tone> = {
  critical: 'critical',
  warning: 'warning',
  info: 'informative',
}

type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

// The server sends a finding's sentence as a catalog key and values (its `message` stays English for the CSV
// and sign-off snapshots); a snapshot from before the keys shows the English text.
function findingText(tr: Tr, f: HygieneFinding): string {
  if (!f.message_key) return f.message
  const counted = f.message_args?.pods ?? f.message_args?.expected ?? f.message_args?.days
  const text = tr(`clusterHygiene.message.${f.message_key}`, f.message, counted === undefined ? f.message_args : { ...f.message_args, count: Number(counted) })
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
  const [allUnread, setAllUnread] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [viewId, setViewId] = useState<string | null>(null)

  // without the full cluster list (admin.clusters.list), the clusters the reader reaches; of those, the ones whose
  // report this user may read
  const { has, namespacesOn } = usePermission()
  const everyCluster = has('admin.clusters.list')
  const canExport = has('admin.hygiene.export')
  const canSignoff = has('admin.hygiene.signoff')
  const { data: reachable = [], error: clustersError } = useQuery({ queryKey: ['clusters', 'all', everyCluster], queryFn: () => clustersApi.listClusters(!everyCluster) })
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
  // A count from checks that did not read all of their lists is not the whole: a 0 says so, another number is a floor.
  // how much of a count was read: 0 all of it, 1 in part (at least n), 2 none
  const countText = (n: number, read = 0) => !read ? n : n > 0 || read === 1 ? `${n}+` : tr('clusterHygiene.notRead', 'Not read')
  const readOf = (c: HygieneReport['counts'] | undefined, key: keyof typeof SEVERITY_TONE | 'exempt') => c?.[`${key}_not_read`] ?? 0
  const checkRead = (notRead: boolean | undefined, n: number) => !notRead ? 0 : n ? 1 : 2
  const checkOptions = [
    { value: 'all', label: tr('clusterHygiene.filter.allChecks', 'All checks') },
    ...(report?.checks ?? []).map((c) => ({ value: c.id, label: `${checkTitle(c.id)} (${countText(perCheck[c.id] ?? 0, checkRead(c.not_read, perCheck[c.id] ?? 0))})` })),
  ]
  const counts = report?.counts
  // every finding the scan found; the report lists at most 5000 of them
  const total = counts ? counts.critical + counts.warning + counts.info + counts.exempt : 0
  const marks = (['critical', 'warning', 'info', 'exempt'] as const).map((k) => counts?.[`${k}_not_read`] ?? 0)
  const totalRead = marks.every((m) => m === 2) ? 2 : marks.some((m) => m) ? 1 : 0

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
    summary: `cluster hygiene check — ${cluster}${viewId ? ' (report as of the last review)' : ''}: ${(['critical', 'warning', 'info', 'exempt'] as const).map((k) => `${k} ${!readOf(report.counts, k) ? report.counts[k] : report.counts[k] > 0 || readOf(report.counts, k) === 1 ? `at least ${report.counts[k]}` : 'not read'}`).join(', ')}${report.collectors.length ? `; ${report.collectors.length} lists could not be read, so their checks were skipped` : ''}`,
    data: {
      cluster, tab, viewing_snapshot: !!viewId, generated_at: report.generated_at,
      server_version: report.server_version, target_version: report.target_version,
      next_due: live?.next_due, due: live?.due, last_reviewed_at: live?.last_review?.reviewed_at,
      ...(live?.last_review_unread ? { last_review_not_read: true } : {}),
      // Past sign-offs: the page on screen, and how many the cluster has
      reviewed_at: tab === 'history' && !(historyError && !historyHasRows) ? history.map((r) => r.reviewed_at) : undefined,
      // the list is the screen's failure when it has no row and an error (a list read as empty and not read again too)
      ...(tab === 'history' && historyError ? failureFields('history', historyError) : {}),
      sign_offs_total: tab === 'history' && historyAnswer && !(historyError && !historyHasRows) ? historyTotal : undefined,
      sign_offs_page: tab === 'history' && historyAnswer && !(historyError && !historyHasRows) ? historyShownPage : undefined,
      // a list that could not be read skipped its checks, and a check the target does not reach did not run: neither's 0 is "none found"
      ...(report.collectors.length ? { lists_not_read: report.collectors } : {}),
      checks: report.checks.map((c) => ({ id: c.id, severity: c.severity, findings: c.not_read && !c.findings ? null : c.findings, exempt: c.not_read && !c.exempt ? null : c.exempt, severities: c.severities, ...(c.applies === false ? { applies: false } : {}), ...(c.not_read ? { not_read: true } : {}) })),
      findings_total: totalRead === 2 && !total ? null : total, listed_findings: report.findings.length, truncated: report.truncated || undefined,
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

  const badge = (f: { severity: HygieneSeverity; exempt?: boolean }, count?: number) => (
    <Badge tone={f.exempt ? 'neutral' : SEVERITY_TONE[f.severity]}>
      {f.exempt ? tr('clusterHygiene.exempt', 'Exempt') : severityLabel(f.severity)}{count !== undefined ? ` ${count}` : ''}
    </Badge>
  )
  // a check's severity, or the severities its findings have when one is not the check's (an expired certificate
  // is critical), each with its count as the cards count them
  const checkSeverity = (c: HygieneReport['checks'][number]) => {
    const found = (['critical', 'warning', 'info'] as const).filter((s) => (c.severities?.[s] ?? 0) > 0)
    if (found.length === 0 || (found.length === 1 && found[0] === c.severity)) return badge({ severity: c.severity })
    return <span className="inline-flex flex-wrap gap-1">{found.map((s) => <span key={s}>{badge({ severity: s }, c.severities?.[s])}</span>)}</span>
  }

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-start gap-4 shrink-0"
        title={<span className="flex items-center gap-2"><ShieldCheck className="w-6 h-6 text-fg-neutral-muted" />{tr('clusterHygiene.title', 'Cluster Hygiene')}</span>}
        description={tr('clusterHygiene.subtitle', 'Configuration risks read from the cluster as you. It covers Pod Security Standards, image tags, resources and Namespace policy. It also covers ServiceAccount tokens, RBAC, TLS expiry and readiness for the next Kubernetes minor. Review, export, sign off.')}
        actions={<div className="flex flex-wrap items-end gap-2">
          <Field className="w-56" label={tr('clusterHygiene.cluster', 'Cluster')}>
            {(ids) => (
              <Select
                id={ids.id}
                size="small"
                options={clusterOptions}
                value={cluster}
                onChange={(v) => { setCluster(v); setViewId(null); setMessage(null); setHistoryFirst(0); setAllUnread(false) }}
                testId="hygiene-cluster"
              />
            )}
          </Field>
          <ActionButton
            variant="brandSolid"
            hcPrimary
            size="small"
            onClick={() => refetch()}
            disabled={isFetching || !!viewId || !cluster}
            loading={isFetching}
          >
            <RefreshCw className="w-4 h-4" />
            {tr('clusterHygiene.refresh', 'Scan again')}
          </ActionButton>
        </div>}
      />

      {viewId && viewed && (
        <Callout
          tone="informative"
          className="shrink-0"
          data-testid="hygiene-snapshot-banner"
          icon={<History />}
          action={
            <ActionButton size="xsmall" onClick={() => setViewId(null)} className="hit-area-40">
              <X className="w-3 h-3" /> {tr('clusterHygiene.snapshot.back', 'Back to now')}
            </ActionButton>
          }
        >
          <span>
            {tr('clusterHygiene.snapshot.viewing', 'Viewing the report as signed off on {{when}} by {{who}}.', { when: formatWhen(viewed.reviewed_at), who: viewed.reviewed_by_email })}
            {viewed.note && <span className="text-fg-brand-contrast"> · {viewed.note}</span>}
          </span>
        </Callout>
      )}

      {clustersError ? <ListReadFailure error={clustersError} list="Clusters" /> : null}
      {(viewId ? viewedError : reportError) && !report && (
        <Callout tone="critical" className="shrink-0" data-testid="hygiene-error">
          {failureText(viewId ? viewedError : reportError)}
          {viewId && (
            <ActionButton size="xsmall" onClick={() => setViewId(null)} className="ml-3 hit-area-40" data-testid="hygiene-snapshot-back">
              {tr('clusterHygiene.snapshot.back', 'Back to now')}
            </ActionButton>
          )}
        </Callout>
      )}
      {/* a Refresh that failed while a report is on screen: that report is the one before */}
      <RefreshFailure failure={!viewId && live ? failureOf(reportError, reportErrorAt) : null} />

      {counts && (
        <div className="shrink-0 grid grid-cols-2 md:grid-cols-4 gap-3" data-testid="hygiene-summary">
          {(['critical', 'warning', 'info', 'exempt'] as const).map((key) => (
            <Stat
              key={key}
              onPress={() => { setTab('findings'); setSeverity(key) }}
              data-testid={`hygiene-card-${key}`}
              label={key === 'exempt' ? tr('clusterHygiene.exempt', 'Exempt') : severityLabel(key)}
              tone={key === 'critical' && counts[key] > 0 ? 'critical' : key === 'warning' && counts[key] > 0 ? 'warning' : undefined}
              value={countText(counts[key], readOf(counts, key))}
            />
          ))}
        </div>
      )}

      {report && (
        <Card padding="sm" className="shrink-0 text-sm flex flex-wrap items-center gap-x-6 gap-y-1" data-testid="hygiene-last-review">
          {!viewId && live && (
            <>
              <span className="text-fg-neutral">
                {live.last_review_unread
                  ? tr('clusterHygiene.reviewUnread', 'Past sign-offs could not be read')
                  : live.last_review
                  ? tr('clusterHygiene.lastReview', 'Last sign-off {{when}} by {{who}}', { when: formatWhen(live.last_review.reviewed_at), who: live.last_review.reviewed_by_email })
                  : tr('clusterHygiene.noReview', 'Not signed off yet')}
              </span>
              {!live.last_review_unread && <span className={live.due ? 'text-fg-critical-contrast font-medium' : 'text-fg-neutral'}>
                {live.next_due
                  ? tr(live.due ? 'clusterHygiene.overdue' : 'clusterHygiene.nextDue', live.due ? 'Overdue since {{when}}' : 'Next due {{when}}', { when: formatWhen(live.next_due) })
                  : tr('clusterHygiene.intervalHint', 'A sign-off is due every {{days}} days.', { days: live.interval_days })}
                {live.due && live.next_due && <AlertTriangle className="inline w-4 h-4 ml-1" />}
              </span>}
            </>
          )}
          <span className="text-fg-neutral-subtle">
            {tr('clusterHygiene.generatedAt', 'Scanned {{when}} · Namespaces not checked: {{namespaces}}', {
              when: formatWhen(report.generated_at),
              namespaces: report.excluded_namespaces.length ? report.excluded_namespaces.join(', ') : '-',
            })}
          </span>
          {report.target_version && (
            <span className="text-fg-neutral-muted" data-testid="hygiene-target">
              {tr('clusterHygiene.target', 'Upgrade checks target {{target}} (server {{server}})', { target: report.target_version, server: report.server_version })}
            </span>
          )}
        </Card>
      )}

      {report && report.collectors.length > 0 && (
        <Callout tone="warning" className="shrink-0" data-testid="hygiene-collectors" title={tr('clusterHygiene.collectors', 'Could not read these lists, so their checks were skipped:')}>
          {/* a long list keeps the table's place: a few lines, and the rest scrolls in the box once asked for */}
          <div tabIndex={0} role="region" aria-label={tr('clusterHygiene.collectors', 'Could not read these lists, so their checks were skipped:')} className="max-h-32 overflow-y-auto">
          <ul className="list-disc pl-5 space-y-0.5">
            {(allUnread ? report.collectors : report.collectors.slice(0, UNREAD_SHOWN)).map((c) => <li key={c.what}><span className="font-mono">{c.what}</span> — {c.error}</li>)}
          </ul>
          </div>
          {report.collectors.length > UNREAD_SHOWN && (
            <LinkButton aria-expanded={allUnread} onClick={() => setAllUnread((v) => !v)} data-testid="hygiene-collectors-more">
              {allUnread ? tr('clusterHygiene.collectorsFewer', 'Show fewer') : tr('clusterHygiene.collectorsAll', 'Show all {{count}} lists', { count: report.collectors.length })}
            </LinkButton>
          )}
        </Callout>
      )}

      <div className="shrink-0 flex flex-wrap items-center gap-2">
        <ChipGroup aria-label={tr('clusterHygiene.title', 'Cluster Hygiene')}>
          <Chip onClick={() => setTab('findings')} selected={tab === 'findings'} data-testid="hygiene-tab-findings" count={report ? `(${countText(total, totalRead)})` : undefined}>
            {tr('clusterHygiene.tab.findings', 'Findings')}{' '}
          </Chip>
          <Chip onClick={() => setTab('checks')} selected={tab === 'checks'} data-testid="hygiene-tab-checks">
            {tr('clusterHygiene.tab.checks', 'Checks')}
          </Chip>
          <Chip onClick={() => setTab('history')} selected={tab === 'history'} data-testid="hygiene-tab-history">
            <History className="w-4 h-4" /> {tr('clusterHygiene.tab.history', 'Past sign-offs')}
          </Chip>
        </ChipGroup>
        {(message || (!viewId && (canExport || canSignoff))) && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {message && <SnackbarNotice message={message} tone="positive" testId="hygiene-signoff-message" onShown={() => setMessage(null)} />}
            {!viewId && canExport && (
              <>
                {(['csv', 'json'] as const).map((format) => (
                  <ActionButton key={format} variant="brandSolid" hcPrimary onClick={() => download(format)} disabled={!live || !!downloading} loading={downloading === format} data-testid={`hygiene-export-${format}`}>
                    <Download className="w-4 h-4" />
                    {downloading === format ? tr('common.downloading', 'Downloading…') : format.toUpperCase()}
                  </ActionButton>
                ))}
              </>
            )}
            {/* the sign-off is a window, so the findings keep the screen's height */}
            {!viewId && canSignoff && (
              <ActionButton variant="brandSolid" onClick={() => { setError(null); setSigning(true) }} disabled={!live} data-testid="hygiene-signoff-open">
                <ShieldCheck className="w-4 h-4" /> {tr('clusterHygiene.signoff.button', 'Sign off')}
              </ActionButton>
            )}
          </div>
        )}
      </div>

      <ActionFailure error={downloadFailure?.error} action="download" testId="hygiene-export-failed" className="shrink-0" />

      {tab === 'findings' && (
        <>
          <div className="shrink-0 flex flex-wrap items-end gap-2">
            <div className="min-w-[11rem]">
              <Select size="small" options={severityOptions} value={severity} onChange={(v) => setSeverity(v as SeverityFilter)} testId="hygiene-filter-severity" />
            </div>
            <div className="w-[18rem]">
              <Select size="small" options={checkOptions} value={check} onChange={setCheck} testId="hygiene-filter-check" />
            </div>
            <TextField
              size="small"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr('clusterHygiene.search', 'Search Namespace, name, message, kind, container, exemption reason…')}
              className="flex-1 min-w-48"
            />
          </div>
          {report?.truncated && (
            <Callout tone="warning" className="shrink-0" data-testid="hygiene-truncated">
              {tr('clusterHygiene.truncated', 'Only the {{shown}} most severe of the {{total}} findings are listed; the cards and the Checks tab count all of them.', { shown: report.findings.length, total })}
            </Callout>
          )}
          <Card {...{ ref: findingsTable.containerRef }} fill>
            <div ref={findingsTable.bodyRef} className="overflow-x-auto flex-1 min-h-0">
              <Table className="min-w-full" data-testid="hygiene-findings-table">
                <TableHead ref={findingsTable.theadRef}>
                  <tr className="whitespace-nowrap">
                    <Th>{tr('clusterHygiene.col.severity', 'Severity')}</Th>
                    <Th>{tr('clusterHygiene.col.check', 'Check')}</Th>
                    <Th>Namespace</Th>
                    <Th>{tr('clusterHygiene.col.object', 'Object')}</Th>
                    <Th>{tr('clusterHygiene.col.message', 'Details')}</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {isLoading || (viewId && !viewed && !viewedError) ? (
                    <TableSkeletonRows columns={FINDING_COLUMNS} label={tr('clusterHygiene.scanning', 'Scanning…')} />
                  ) : findings.length === 0 && scanFailed ? null : findings.length === 0 ? (
                    <tr><td colSpan={FINDING_COLUMNS}>
                      {/* a report with findings that the filters or the search leave none of is not a clean report */}
                      <ResultSection size="small"
                        data-testid="hygiene-empty"
                        title={(report?.findings.length ?? 0) > 0
                          ? t('common.noSearchResults', { defaultValue: 'No results found.' })
                          : report?.collectors.length
                          ? tr('clusterHygiene.emptyNotRead', 'No findings in what could be read.')
                          : tr('clusterHygiene.empty', 'Nothing to show.')}
                      />
                    </td></tr>
                  ) : pagedFindings.map((f, i) => {
                    const onOpen = openFinding(f)
                    return (
                    <tr
                      key={`${f.check}-${f.kind}-${f.namespace}-${f.name}-${f.container}-${i}`}
                      ref={i === 0 ? findingsTable.firstRowRef : undefined}
                      {...(onOpen ? openOnPress(onOpen) : {})}
                      data-openable={onOpen ? 'true' : 'false'}
                      className={`text-fg-neutral align-top ${onOpen ? 'cursor-pointer hover:bg-bg-neutral-weak/30' : ''}`}
                      data-testid="hygiene-finding-row"
                    >
                      <td className="px-4 py-2">{badge(f)}</td>
                      <td className="px-4 py-2">{checkTitle(f.check)}</td>
                      <td className="px-4 py-2 whitespace-nowrap">{f.namespace || '-'}</td>
                      <td className="px-4 py-2">
                        <span className="text-fg-neutral">{f.kind}/<wbr />{f.name}</span>
                        {f.container && <span className="text-fg-neutral-muted"> · {f.container}</span>}
                        {f.pods && f.pods > 1 ? <span className="text-fg-neutral-subtle"> · {tr('clusterHygiene.pods', '{{count}} Pods', { count: f.pods })}</span> : null}
                      </td>
                      <td className="px-4 py-2">
                        <span className="block min-w-[200px] [overflow-wrap:anywhere]">{findingText(tr, f)}</span>
                        {f.exempt && f.exempt_reason && <div className="text-xs text-fg-neutral-muted mt-0.5">{tr('clusterHygiene.exemptReason', 'Exempt: {{reason}}', { reason: f.exempt_reason })}</div>}
                      </td>
                    </tr>
                    )
                  })}
                </TableBody>
                <TableFillerRows count={findingsPerPage - pagedFindings.length} columnCount={FINDING_COLUMNS} cellClassName="py-2" />
              </Table>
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
          </Card>
        </>
      )}

      {tab === 'checks' && report && (
        <Card className="flex-1 min-h-0 overflow-auto">
          <Table className="min-w-full" data-testid="hygiene-checks-table" data-list-bounded="check catalog">
            <TableHead>
              <tr className="whitespace-nowrap">
                <Th>{tr('clusterHygiene.col.check', 'Check')}</Th>
                <Th>{tr('clusterHygiene.col.severity', 'Severity')}</Th>
                <Th align="right">{tr('clusterHygiene.col.findings', 'Findings')}</Th>
                <Th align="right">{tr('clusterHygiene.exempt', 'Exempt')}</Th>
                <Th>{tr('clusterHygiene.col.refs', 'Basis')}</Th>
              </tr>
            </TableHead>
            <TableBody>
              {report.checks.map((c) => (
                <tr key={c.id} className={`${c.applies === false ? 'text-fg-neutral-subtle' : 'text-fg-neutral'}`} data-testid="hygiene-check-row" data-applies={c.applies === false ? 'false' : 'true'}>
                  <td className="px-4 py-2">
                    <LinkButton tone="neutral" onClick={() => { setCheck(c.id); setSeverity('all'); setTab('findings') }} className={c.applies === false ? 'text-left' : 'text-left text-fg-neutral'}>{checkTitle(c.id)}</LinkButton>
                    <div className="text-t1 font-mono text-fg-neutral-subtle">
                      {c.id}
                      {c.applies === false && c.since ? <span className="ml-2 font-sans">{tr('clusterHygiene.fromTarget', 'from target v1.{{since}}', { since: c.since })}</span> : null}
                    </div>
                  </td>
                  <td className="px-4 py-2">{checkSeverity(c)}</td>
                  <td className="px-4 py-2 text-right">{countText(c.findings, checkRead(c.not_read, c.findings))}</td>
                  <td className="px-4 py-2 text-right">{countText(c.exempt, checkRead(c.not_read, c.exempt))}</td>
                  <td className="px-4 py-2 text-xs text-fg-neutral-muted">{c.refs}</td>
                </tr>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {tab === 'history' && (
        <Card {...{ ref: historyTable.containerRef }} fill>
          {historyError && historyHasRows && <RefreshFailure failure={failureOf(historyError, historyErrorAt)} className="px-3 pt-2" />}
          <div ref={historyTable.bodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table className="min-w-full" data-testid="hygiene-history-table">
              <TableHead ref={historyTable.theadRef}>
                <tr>
                  <Th>{tr('clusterHygiene.col.reviewedAt', 'Signed off')}</Th>
                  <Th>{tr('clusterHygiene.col.reviewedBy', 'By')}</Th>
                  <Th>{tr('clusterHygiene.col.note', 'Note')}</Th>
                  <Th>{tr('clusterHygiene.col.counts', 'Critical / warning / info / exempt')}</Th>
                  <Th />
                </tr>
              </TableHead>
              <TableBody>
                {historyLoading ? (
                  <TableSkeletonRows columns={HISTORY_COLUMNS} label={tr('clusterHygiene.loading', 'Loading…')} />
                ) : history.length === 0 ? (
                  <tr><td colSpan={HISTORY_COLUMNS}>
                    <ResultSection size="small"
                      tone={historyError ? 'critical' : 'neutral'}
                      data-testid={historyError ? 'hygiene-history-error' : undefined}
                      title={historyError ? failureText(historyError) : tr('clusterHygiene.noHistory', 'This cluster has not been signed off yet.')}
                    />
                  </td></tr>
                ) : history.map((h, i) => (
                  <tr key={h.id} ref={i === 0 ? historyTable.firstRowRef : undefined} className="text-fg-neutral" data-testid="hygiene-history-row">
                    <td className="px-4 py-2 whitespace-nowrap text-fg-neutral" title={utcTitle(h.reviewed_at)}>{formatWhen(h.reviewed_at)}</td>
                    <td className="px-4 py-2">{h.reviewed_by_email}</td>
                    <td className="px-4 py-2">{h.note || '-'}</td>
                    <td className="px-4 py-2 whitespace-nowrap">{(['critical', 'warning', 'info', 'exempt'] as const).map((k) => h.counts?.[k] === undefined ? '-' : countText(h.counts[k], readOf(h.counts, k))).join(' / ')}</td>
                    <td className="px-4 py-2 text-right">
                      <ActionButton size="xsmall" onClick={() => { setViewId(h.id); setTab('findings') }}>
                        {tr('clusterHygiene.open', 'Open')}
                      </ActionButton>
                    </td>
                  </tr>
                ))}
              </TableBody>
              <TableFillerRows count={historyTable.rowsPerPage - history.length} columnCount={HISTORY_COLUMNS} cellClassName="py-2" />
            </Table>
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
        </Card>
      )}

      <Dialog
        open={signWindow}
        size="md"
        title={tr('clusterHygiene.signoff.title', 'Sign off this cluster')}
        subtitle={tr('clusterHygiene.signoff.hint', 'Stores the report as it stands with your name, the time and your note. Fix or exempt findings first (annotations kubeast.io/hygiene-exempt and kubeast.io/hygiene-exempt-reason).')}
        onClose={() => setSigning(false)}
        busy={signoff.isPending}
        testId="hygiene-signoff-panel"
        footerStart={error ? <span className="text-fg-critical-contrast">{error}</span> : undefined}
        footer={
          <>
            <ActionButton size="small" className="hit-area-40" onClick={() => setSigning(false)} disabled={signoff.isPending}>
              {tr('common.cancel', 'Cancel')}
            </ActionButton>
            <ActionButton size="small" variant="brandSolid" onClick={() => signoff.mutate()} disabled={signoff.isPending || !live} loading={signoff.isPending} data-testid="hygiene-signoff">
              <ShieldCheck className="w-4 h-4" />
              {tr('clusterHygiene.signoff.button', 'Sign off')}
            </ActionButton>
          </>
        }
      >
        <Textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={2000}
          rows={4}
          placeholder={tr('clusterHygiene.signoff.notePlaceholder', 'Findings and actions taken (optional)')}
          data-testid="hygiene-signoff-note"
          className="w-full"
        />
      </Dialog>
    </PageShell>
  )
}
