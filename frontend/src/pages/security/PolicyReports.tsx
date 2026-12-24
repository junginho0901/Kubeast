import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api } from '@/services/api'
import type { PolicyReportNamespaceRow, PolicyReportPolicyRow, PolicyReportResult, PolicyReportResults, PolicyReportSummary } from '@/services/api/types'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ListPager } from '@/components/ui/TablePagination'
import Select from '@/components/ui/Select'
import { useAIContext } from '@/hooks/useAIContext'
import { refreshAll, refreshList, useRefresh } from '@/hooks/useRefresh'
import { useHeldRead } from '@/hooks/useHeldRead'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import { policyResultTarget } from '@/utils/detailTargets'
import { formatTime, utcTitle } from '@/utils/time'
import { keepSameRead } from '@/utils/keepSameRead'
import { serverPageRead } from '@/utils/fitServerPage'
import { openOnPress } from '@/components/openOnPress'
import { RefreshCw } from '@/components/ui/icons'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { Card } from '@/components/ui/Card'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Stat } from '@/components/ui/Stat'

// Security → Policy Reports: what the cluster's policy engine (Kyverno, Trivy Operator, …) wrote into
// wgpolicyk8s.io PolicyReports, aggregated by policy and by namespace, with the rows behind them.
// Read-only; a cluster without the CRD says so. The results are paged and sorted by the server.

type Tab = 'policies' | 'namespaces' | 'results'
type ResultFilter = 'problems' | 'fail' | 'warn' | 'error' | 'pass' | 'skip' | 'all'
type SortKey = null | 'name' | 'fail' | 'warn' | 'pass' | 'result' | 'policy' | 'namespace'
const RESULT_PARAM: Record<ResultFilter, string> = { problems: '', fail: 'fail', warn: 'warn', error: 'error', pass: 'pass', skip: 'skip', all: 'pass,fail,warn,error,skip' }
const RESULT_TONE: Record<string, Tone> = { fail: 'critical', error: 'critical', warn: 'warning', pass: 'positive', skip: 'neutral' }
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']
// a policy is its name within its source (two engines may name a policy alike)
const policyKey = (p: { policy: string; source?: string }) => `${p.source ?? ''}\n${p.policy}`

export default function PolicyReports() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const queryClient = useQueryClient()
  const { open: openDetail } = useResourceDetail()
  const [tab, setTab] = useState<Tab>('policies')
  const [namespace, setNamespace] = useState('')
  const [resultFilter, setResultFilter] = useState<ResultFilter>('problems')
  const [severity, setSeverity] = useState('')
  const [policyFilter, setPolicyFilter] = useState('')
  const cut = policyFilter.indexOf('\n')
  const policySource = cut < 0 ? '' : policyFilter.slice(0, cut)
  const policy = cut < 0 ? '' : policyFilter.slice(cut + 1)
  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)

  const statusQuery = useQuery({
    queryKey: ['cluster', 'policyreports', 'status'],
    queryFn: () => api.getPolicyReportStatus(),
    staleTime: 60_000,
    retry: false,
  })
  // a read again that the cluster now refuses takes its answer down and says refused; another failure keeps the answer with a failure line (heldRead)
  const statusRead = useHeldRead(statusQuery)
  const status = { data: statusRead.data, isError: statusQuery.isError, error: statusQuery.error, isLoading: statusQuery.isLoading }
  const installed = status.data?.installed === true
  // a status read that did not answer is told as that, never as the CRD being absent; one that fails while the last answer is held keeps the table and the failure line under the header says it
  const statusFailure = useMemo(() => (status.isError && !status.data ? classifyReadFailure(status.error) : null), [status.isError, status.data, status.error])
  const notInstalled = !!status.data && !installed
  const summaryQuery = useQuery({
    queryKey: ['cluster', 'policyreports', 'summary', namespace],
    queryFn: () => api.getPolicyReportSummary(namespace),
    enabled: installed,
    retry: false,
  })
  const summaryRead = useHeldRead(summaryQuery, namespace)
  const summary = useMemo<PolicyReportSummary | null>(
    () => (summaryRead.data && !Array.isArray(summaryRead.data) ? (summaryRead.data as PolicyReportSummary) : null),
    [summaryRead.data],
  )
  const { data: namespaceList } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30_000,
    enabled: installed,
  })

  const search = searchQuery.trim().toLowerCase()
  const policyRows = useMemo<PolicyReportPolicyRow[]>(() => {
    const rows = summary?.policies ?? []
    return search ? rows.filter((r) => r.policy.toLowerCase().includes(search) || (r.category || '').toLowerCase().includes(search)) : rows
  }, [summary, search])
  const namespaceRows = useMemo<PolicyReportNamespaceRow[]>(() => {
    const rows = summary?.namespaces ?? []
    return search ? rows.filter((r) => r.namespace.toLowerCase().includes(search)) : rows
  }, [summary, search])
  // the same policy name from two sources: the picker names the source
  const sharedPolicyNames = useMemo(() => {
    const seen = new Map<string, number>()
    for (const p of summary?.policies ?? []) seen.set(p.policy, (seen.get(p.policy) ?? 0) + 1)
    return new Set([...seen].filter(([, n]) => n > 1).map(([name]) => name))
  }, [summary])

  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
      return
    }
    setSortKey(null)
  }

  const sortBy = <T,>(list: T[], value: (item: T) => string | number): T[] => {
    if (!sortKey) return list
    const copy = [...list]
    copy.sort((a, b) => {
      const av = value(a)
      const bv = value(b)
      if (typeof av === 'number' && typeof bv === 'number') return sortDir === 'asc' ? av - bv : bv - av
      return sortDir === 'asc' ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av))
    })
    return copy
  }
  const sortedPolicies = useMemo(() => sortBy(policyRows, (r) => {
    switch (sortKey) {
      case 'name': case 'policy': return r.policy
      case 'fail': return r.fail
      case 'warn': return r.warn
      case 'pass': return r.pass
      default: return ''
    }
  }), [policyRows, sortKey, sortDir]) // eslint-disable-line react-hooks/exhaustive-deps
  const sortedNamespaces = useMemo(() => sortBy(namespaceRows, (r) => {
    switch (sortKey) {
      case 'name': case 'namespace': return r.namespace
      case 'fail': return r.fail
      case 'warn': return r.warn
      case 'pass': return r.pass
      default: return ''
    }
  }), [namespaceRows, sortKey, sortDir]) // eslint-disable-line react-hooks/exhaustive-deps

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage, fit } = useAdaptiveTable({
    recalculationKey: tab === 'results' ? tab : `${tab}:${tab === 'policies' ? sortedPolicies.length : sortedNamespaces.length}`,
  })
  // the results tab asks the server for the page on screen, in the order of its header, and searches once typing pauses
  const [resultsSearch, setResultsSearch] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setResultsSearch(searchQuery), 250)
    return () => clearTimeout(id)
  }, [searchQuery])
  const resultsSort = sortKey === 'result' || sortKey === 'policy' || sortKey === 'namespace' || sortKey === 'name' ? sortKey : undefined
  const resultsParams = {
    namespace, policy, source: policySource, result: RESULT_PARAM[resultFilter], severity, search: resultsSearch,
    ...serverPageRead(currentPage, rowsPerPage, fit), sort: resultsSort, dir: sortDir,
  }
  const resultsKey = ['cluster', 'policyreports', 'results', resultsParams]
  // the rows stay while another page or order of them loads; another filter or search waits for its own answer
  const resultsQuery = useQuery({
    queryKey: resultsKey,
    queryFn: () => api.getPolicyReportResults(resultsParams),
    enabled: installed && tab === 'results',
    placeholderData: keepSameRead(resultsKey, ['offset', 'limit', 'sort', 'dir']),
    retry: false,
  })
  const resultsRead = useHeldRead(resultsQuery, resultsKey)
  const results = useMemo<PolicyReportResults | null>(
    () => (resultsRead.data && !Array.isArray(resultsRead.data) ? (resultsRead.data as PolicyReportResults) : null),
    [resultsRead.data],
  )
  // with Fit the first page is one block cut at the rows that fit (utils/fitServerPage)
  const pagedResults = useMemo<PolicyReportResult[]>(() => (results?.rows ?? []).slice(0, rowsPerPage), [results, rowsPerPage])
  const clusterReportsError = summary?.cluster_reports_error || results?.cluster_reports_error

  const rowCount = tab === 'policies' ? sortedPolicies.length : tab === 'namespaces' ? sortedNamespaces.length : (results?.total ?? 0)
  const totalPages = Math.max(1, Math.ceil(rowCount / rowsPerPage))
  useEffect(() => {
    setCurrentPage(1)
    setSortKey(null)
  }, [tab, namespace, policyFilter, resultFilter, severity, searchQuery])
  useEffect(() => {
    if (tab === 'results') setCurrentPage(1)
  }, [sortKey, sortDir]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])
  const pageSlice = <T,>(list: T[]): T[] => list.slice((currentPage - 1) * rowsPerPage, currentPage * rowsPerPage)
  const pagedPolicies = useMemo(() => pageSlice(sortedPolicies), [sortedPolicies, currentPage, rowsPerPage]) // eslint-disable-line react-hooks/exhaustive-deps
  const pagedNamespaces = useMemo(() => pageSlice(sortedNamespaces), [sortedNamespaces, currentPage, rowsPerPage]) // eslint-disable-line react-hooks/exhaustive-deps

  // The Results tab's rows are told once they are read: nothing is counted while the first read is on its way, and a
  // read that failed or was refused says so with its reason, as the table does, never "0 results".
  const resultsUnread = tab === 'results' && !results
  const resultsError = resultsUnread && resultsQuery.isError ? resultsQuery.error : null
  const aiSnapshot = useMemo(() => {
    if (statusFailure) {
      return { source: 'base' as const, summary: `Policy reports — ${statusFailure.refused ? 'the check for PolicyReports was refused' : 'could not check for PolicyReports'}: ${statusFailure.reason}`, data: failureFields('status', status.error) }
    }
    if (notInstalled) {
      return { source: 'base' as const, summary: 'Policy reports — PolicyReport (wgpolicyk8s.io) is not installed on this cluster', data: { not_installed: 'policyreports' } }
    }
    if (!summary) {
      // the totals did not come: the screen says why (a tab's own table, or the line over the Results rows), so does the layer
      if (!summaryQuery.isError) return null
      const failure = classifyReadFailure(summaryQuery.error)
      return {
        source: 'base' as const,
        summary: `Policy reports — ${failure.refused ? 'the summary was refused' : 'could not read the summary'}: ${failure.reason}`,
        data: {
          filters: { tab, namespace: namespace || undefined, policy: policy || undefined, policySource: policySource || undefined, result: resultFilter, severity: severity || undefined, search: searchQuery || undefined },
          ...failureFields('summary', summaryQuery.error),
          ...(resultsError ? failureFields('results', resultsError) : {}),
          ...(tab === 'results' && !resultsUnread ? summarizeList(pagedResults as unknown as Record<string, unknown>[], {
            total: rowCount, currentPage, pageSize: rowsPerPage, topN: rowsPerPage,
            pickFields: ['result', 'severity', 'policy', 'rule', 'kind', 'api_version', 'name', 'selector', 'namespace', 'message'],
          }) : {}),
        },
      }
    }
    const list = tab === 'policies' ? pagedPolicies : tab === 'namespaces' ? pagedNamespaces : pagedResults
    const unread = resultsError ? (classifyReadFailure(resultsError).refused ? '; the results were refused' : '; the results could not be read') : ''
    return {
      source: 'base' as const,
      summary: `Policy reports: ${summary.totals.fail} fail, ${summary.totals.warn} warn, ${summary.totals.error} error over ${summary.reports} reports (${tab})${unread}`,
      data: {
        filters: { tab, namespace: namespace || undefined, policy: policy || undefined, policySource: policySource || undefined, result: resultFilter, severity: severity || undefined, search: searchQuery || undefined, scoped: summary.scoped },
        stats: { ...summary.totals, reports: summary.reports, truncated: summary.truncated, cluster_reports_error: clusterReportsError },
        ...(resultsError ? failureFields('results', resultsError) : {}),
        // the table draws a failure row when a list was read and a later read failed: the chat says it beside the numbers
        ...(!resultsError && (tab === 'results' ? resultsQuery.isError : summaryQuery.isError) ? failureFields(tab === 'results' ? 'results' : 'summary', tab === 'results' ? resultsQuery.error : summaryQuery.error) : {}),
        ...(resultsUnread ? {} : summarizeList(list as unknown as Record<string, unknown>[], {
          total: rowCount,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: tab === 'results'
            ? ['result', 'severity', 'policy', 'rule', 'kind', 'api_version', 'name', 'selector', 'namespace', 'message']
            : tab === 'policies' ? ['policy', 'category', 'severity', 'source', 'fail', 'warn', 'error', 'pass', 'skip'] : ['namespace', 'policies', 'fail', 'warn', 'error', 'pass', 'skip'],
        })),
      },
    }
  }, [statusFailure, status.error, notInstalled, summary, summaryQuery.isError, summaryQuery.error, resultsQuery.isError, resultsQuery.error, clusterReportsError, tab, pagedPolicies, pagedNamespaces, pagedResults, resultsUnread, resultsError, rowCount, currentPage, rowsPerPage, namespace, policy, policySource, resultFilter, severity, searchQuery])
  useAIContext(aiSnapshot, [aiSnapshot])

  // Force refresh: past the server's one-minute cache, so a fix shows up as soon as the engine reports it.
  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(async () => {
    await queryClient.invalidateQueries({ queryKey: ['cluster', 'policyreports', 'status'] }, { throwOnError: true })
    // as the status just read it, not as it was when the button was drawn
    if ((queryClient.getQueryData(['cluster', 'policyreports', 'status']) as { installed?: boolean } | undefined)?.installed === true) {
      // both are read whatever the other answers: a refused summary does not leave the results tab's rows unread; the first failure is the Refresh's
      await refreshAll([
        refreshList(queryClient, ['cluster', 'policyreports', 'summary', namespace], () => api.getPolicyReportSummary(namespace, true)),
        ...(tab === 'results' ? [refreshList(queryClient, resultsKey, () => api.getPolicyReportResults(resultsParams, true))] : []),
      ])
    }
  })

  const openRow = (r: PolicyReportResult) => {
    const target = policyResultTarget(r)
    return target ? () => openDetail(target) : null
  }
  // a policy or namespace row shows its results: the row leaves with its tab, so the focus goes to the Results tab
  const focusResultsTab = () => document.getElementById('policy-reports-tab-results')?.focus()
  const showPolicy = (p: PolicyReportPolicyRow) => {
    setPolicyFilter(policyKey(p))
    setTab('results')
    focusResultsTab()
  }
  const showNamespace = (ns: string) => {
    setNamespace(ns)
    setTab('results')
    focusResultsTab()
  }
  const resultLabel = (v: string) => tr(`policyReports.result.${v}`, v)
  const columnCount = tab === 'policies' ? 10 : tab === 'namespaces' ? 7 : 8
  const isLoading = tab === 'results' ? resultsQuery.isLoading : summaryQuery.isLoading
  const summaryReadFailure = summaryQuery.isError ? classifyReadFailure(summaryQuery.error) : null
  const isError = tab === 'results' ? resultsQuery.isError : summaryQuery.isError
  const errorDetail = ((tab === 'results' ? resultsQuery.error : summaryQuery.error) as { response?: { data?: { detail?: string } } } | null)?.response?.data?.detail
  const sortHeader = (key: NonNullable<SortKey>, label: string, width: number, { low = false, align = 'left' as 'left' | 'right' } = {}) => (
    <Th width={width} low={low} align={align} className="whitespace-nowrap" sort={sortKey === key && sortDir} onSort={() => handleSort(key)} data-col={key}>{label}</Th>
  )
  const countCells = (r: { fail: number; warn: number; error: number; pass: number; skip: number }) => (
    <>
      <td className="py-3 px-4 text-right text-xs font-mono text-fg-critical-contrast">{r.fail}</td>
      <td className="py-3 px-4 text-right text-xs font-mono text-fg-warning-contrast">{r.warn}</td>
      <td className="col-optional py-3 px-4 text-right text-xs font-mono text-fg-neutral">{r.error}</td>
      <td className="py-3 px-4 text-right text-xs font-mono text-fg-positive-contrast">{r.pass}</td>
      <td className="col-optional py-3 px-4 text-right text-xs font-mono text-fg-neutral-muted">{r.skip}</td>
    </>
  )
  const countHeaders = () => (
    <>
      {sortHeader('fail', tr('policyReports.table.fail', 'Fail'), 72, { align: 'right' })}
      {sortHeader('warn', tr('policyReports.table.warn', 'Warn'), 72, { align: 'right' })}
      <Th align="right" width={72} className="col-optional" data-col="error">{tr('policyReports.table.error', 'Error')}</Th>
      {sortHeader('pass', tr('policyReports.table.pass', 'Pass'), 72, { align: 'right' })}
      <Th align="right" width={72} className="col-optional" data-col="skip">{tr('policyReports.table.skip', 'Skip')}</Th>
    </>
  )

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('policyReports.title', 'Policy Reports')}
        description={tr('policyReports.subtitle', "What the cluster's policy engine (Kyverno, Trivy Operator, …) recorded in PolicyReports: results by policy and by namespace, and the rows behind them. Read-only.")}
        actions={
          <ActionButton
            onClick={handleRefresh}
            title={tr('policyReports.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('policyReports.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <RefreshFailure failure={refreshFailure ?? statusRead.failure} />

      {statusFailure ? (
        <Card padding="none" data-testid={statusFailure.refused ? 'policy-reports-status-refused' : 'policy-reports-status-failed'}>
          <ResultSection size="small" tone="critical" title={tr(statusFailure.refused ? 'policyReports.statusRefused' : 'policyReports.statusFailed', statusFailure.refused ? 'You may not check for policy reports in this cluster: {{reason}}' : 'Could not check for policy reports in this cluster: {{reason}}', { reason: statusFailure.reason })} />
        </Card>
      ) : notInstalled ? (
        <Card padding="none" data-testid="policy-reports-not-installed">
          <ResultSection size="small" title={tr('policyReports.notInstalled', 'PolicyReport (wgpolicyk8s.io) is not installed on this cluster. Install a policy engine that writes policy reports, such as Kyverno with Audit policies, and this page fills in.')} />
        </Card>
      ) : status.isLoading ? (
        <Card padding="none">
          <LoadingSection size={24} label={tr('policyReports.checking', 'Looking for policy reports in this cluster…')} />
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <SegmentedControl
              activation="manual"
              aria-label={tr('policyReports.title', 'Policy Reports')}
              value={tab}
              onValueChange={setTab}
              options={(['policies', 'namespaces', 'results'] as const).map((value) => ({
                value,
                id: `policy-reports-tab-${value}`,
                testId: `policy-reports-tab-${value}`,
                label: value === 'policies' ? tr('policyReports.tabs.policies', 'By policy') : value === 'namespaces' ? tr('policyReports.tabs.namespaces', 'By namespace') : tr('policyReports.tabs.results', 'Results'),
              }))}
            />
            <Select
              size="small"
              testId="policy-reports-namespace"
              value={namespace}
              onChange={setNamespace}
              className="w-52"
              options={[{ value: '', label: tr('policyReports.allNamespaces', 'All namespaces') }, ...(namespaceList ?? []).map((n) => ({ value: n.name, label: n.name, testId: `policy-reports-namespace-opt-${n.name}` }))]}
            />
            {tab === 'results' && (
              <>
                <Select
                  size="small"
                  testId="policy-reports-result"
                  value={resultFilter}
                  onChange={(v) => setResultFilter(v as ResultFilter)}
                  className="w-[11rem]"
                  options={(['problems', 'fail', 'warn', 'error', 'pass', 'skip', 'all'] as ResultFilter[]).map((v) => ({ value: v, label: v === 'problems' ? tr('policyReports.resultFilter.problems', 'Fail · Warn · Error') : v === 'all' ? tr('policyReports.resultFilter.all', 'All results') : resultLabel(v), testId: `policy-reports-result-opt-${v}` }))}
                />
                <Select
                  size="small"
                  testId="policy-reports-severity"
                  value={severity}
                  onChange={setSeverity}
                  className="w-[10rem]"
                  options={[{ value: '', label: tr('policyReports.allSeverities', 'All severities') }, ...SEVERITIES.map((s) => ({ value: s, label: s, testId: `policy-reports-severity-opt-${s}` }))]}
                />
                <Select
                  size="small"
                  testId="policy-reports-policy"
                  value={policyFilter}
                  onChange={setPolicyFilter}
                  className="w-56"
                  options={[{ value: '', label: tr('policyReports.allPolicies', 'All policies') }, ...(summary?.policies ?? []).map((p) => {
                    const shared = sharedPolicyNames.has(p.policy)
                    return { value: policyKey(p), label: shared ? `${p.policy} (${p.source || '-'})` : p.policy, testId: shared ? `policy-reports-policy-opt-${p.policy}-${p.source || ''}` : `policy-reports-policy-opt-${p.policy}` }
                  })]}
                />
              </>
            )}
            {summary && (
              <p className="text-xs text-fg-neutral-muted" data-testid="policy-reports-source">
                {tr('policyReports.source', '{{reports}} reports · {{time}}', { reports: summary.reports, time: formatTime(summary.generated_at) })}
              </p>
            )}
          </div>

          <div className="shrink-0">
            <SearchInput size="small"
              aria-label={tab === 'results' ? tr('policyReports.searchResults', 'Search by policy, rule, resource name or selector, namespace or message…') : tab === 'namespaces' ? tr('policyReports.searchNamespaces', 'Search by namespace…') : tr('policyReports.searchPlaceholder', 'Search by policy or category…')}
              placeholder={tab === 'results' ? tr('policyReports.searchResults', 'Search by policy, rule, resource name or selector, namespace or message…') : tab === 'namespaces' ? tr('policyReports.searchNamespaces', 'Search by namespace…') : tr('policyReports.searchPlaceholder', 'Search by policy or category…')}
              value={searchQuery}
              onValueChange={setSearchQuery}
              data-testid="policy-reports-search"
              className="w-full"
            />
          </div>

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 shrink-0">
            {([
              ['fail', tr('policyReports.result.fail', 'fail'), summary?.totals.fail, 'critical'],
              ['warn', tr('policyReports.result.warn', 'warn'), summary?.totals.warn, 'warning'],
              ['error', tr('policyReports.result.error', 'error'), summary?.totals.error, 'neutral'],
              ['pass', tr('policyReports.result.pass', 'pass'), summary?.totals.pass, 'positive'],
              ['skip', tr('policyReports.result.skip', 'skip'), summary?.totals.skip, 'neutral'],
            ] as [string, string, number | undefined, Tone][]).map(([key, label, value, tone]) => (
              <Stat key={key} label={label} tone={tone} value={<span data-testid={`policy-reports-stat-${key}`}>{summary ? value : '-'}</span>} />
            ))}
          </div>

          {tab === 'results' && !summary && summaryQuery.isError && (
            <p className="text-sm text-fg-warning-contrast shrink-0" data-testid={summaryReadFailure?.refused ? 'policy-reports-summary-refused' : 'policy-reports-summary-failed'}>
              {tr(summaryReadFailure?.refused ? 'policyReports.summaryRefused' : 'policyReports.summaryFailed', summaryReadFailure?.refused ? 'You may not read the totals: {{reason}}' : 'Could not read the totals: {{reason}}', { reason: summaryReadFailure?.reason })}
            </p>
          )}
          {summary?.scoped && (
            <p className="text-sm text-fg-warning-contrast shrink-0" data-testid="policy-reports-scoped">
              {tr('policyReports.scoped', 'Only the namespaces of your grant are counted.')}
            </p>
          )}
          {clusterReportsError && (
            <p className="text-sm text-fg-warning-contrast shrink-0" data-testid="policy-reports-cluster-error">
              {tr('policyReports.clusterReportsNotCounted', 'Results the cluster reports hold are not counted here: {{error}}', { error: clusterReportsError })}
            </p>
          )}
          {(summary?.truncated || results?.truncated) && (
            <p className="text-sm text-fg-warning-contrast shrink-0" data-testid="policy-reports-truncated">
              {tr('policyReports.truncated', 'The cluster has more reports than this page reads at once; narrow by namespace or policy to see them all.')}
            </p>
          )}

          <Card ref={tableContainerRef} fill>
            <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
              <Table fixed minWidth={760} data-testid="policy-reports-table" data-tab={tab}>
                <TableHead ref={theadRef}>
                  {tab === 'policies' && (
                    <tr>
                      {sortHeader('policy', tr('policyReports.table.policy', 'Policy'), 200)}
                      <Th width={130} className="col-optional" data-col="category">{tr('policyReports.table.category', 'Category')}</Th>
                      <Th width={90} data-col="severity">{tr('policyReports.table.severity', 'Severity')}</Th>
                      <Th width={170} className="col-optional" data-col="source">{tr('policyReports.table.source', 'Source')}</Th>
                      {countHeaders()}
                      <Th low align="right" width={110} className="whitespace-nowrap" data-col="namespaces">{tr('policyReports.table.namespaces', 'Namespaces')}</Th>
                    </tr>
                  )}
                  {tab === 'namespaces' && (
                    <tr>
                      {sortHeader('namespace', tr('policyReports.table.namespace', 'Namespace'), 260)}
                      <Th align="right" width={100} data-col="policies">{tr('policyReports.table.policies', 'Policies')}</Th>
                      {countHeaders()}
                    </tr>
                  )}
                  {tab === 'results' && (
                    <tr>
                      {sortHeader('result', tr('policyReports.table.result', 'Result'), 80)}
                      {sortHeader('policy', tr('policyReports.table.policy', 'Policy'), 180)}
                      {sortHeader('name', tr('policyReports.table.resource', 'Resource'), 240)}
                      {sortHeader('namespace', tr('policyReports.table.namespace', 'Namespace'), 140, { low: true })}
                      <Th width={250} data-col="message">{tr('policyReports.table.message', 'Message')}</Th>
                      <Th width={90} className="col-optional" data-col="severity">{tr('policyReports.table.severity', 'Severity')}</Th>
                      <Th width={140} className="col-optional" data-col="rule">{tr('policyReports.table.rule', 'Rule')}</Th>
                      <Th low width={180} data-col="time">{tr('policyReports.table.time', 'Time')}</Th>
                    </tr>
                  )}
                </TableHead>
                <TableBody>
                  {tab === 'policies' && pagedPolicies.map((r, idx) => (
                    <tr ref={idx === 0 ? firstRowRef : undefined} key={policyKey(r)} data-testid="policy-report-row" className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer" {...openOnPress(() => showPolicy(r))}>
                      <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate" title={r.policy}>{r.policy}</span></td>
                      <td className="col-optional py-3 px-4 text-xs"><span className="block truncate" title={r.category}>{r.category || '-'}</span></td>
                      <td className="py-3 px-4 text-xs">{r.severity || '-'}</td>
                      <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate" title={r.source}>{r.source || '-'}</span></td>
                      {countCells(r)}
                      <td className="col-low py-3 px-4 text-right text-xs font-mono" title={r.namespaces.join(', ') || undefined}>{r.namespaces.length}</td>
                    </tr>
                  ))}
                  {tab === 'namespaces' && pagedNamespaces.map((r, idx) => (
                    <tr ref={idx === 0 ? firstRowRef : undefined} key={r.namespace || '(cluster)'} data-testid="policy-report-row" className={`text-fg-neutral hover:bg-bg-layer-default/60 ${r.namespace ? 'cursor-pointer' : ''}`} {...(r.namespace ? openOnPress(() => showNamespace(r.namespace)) : {})}>
                      <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{r.namespace || tr('policyReports.clusterScope', 'Cluster-scoped')}</span></td>
                      <td className="py-3 px-4 text-right text-xs font-mono">{r.policies}</td>
                      {countCells(r)}
                    </tr>
                  ))}
                  {tab === 'results' && pagedResults.map((r, idx) => {
                    const onOpen = openRow(r)
                    return (
                    <tr ref={idx === 0 ? firstRowRef : undefined} key={`${r.report}/${r.policy}/${r.rule}/${r.name}/${idx}`} data-testid="policy-report-row" className={`text-fg-neutral hover:bg-bg-layer-default/60 ${onOpen ? 'cursor-pointer' : ''}`} {...(onOpen ? openOnPress(onOpen) : {})}>
                      <td className="py-3 px-4"><Badge tone={RESULT_TONE[r.result] ?? 'neutral'} data-testid="policy-report-result">{resultLabel(r.result)}</Badge></td>
                      <td className="py-3 px-4 text-xs font-medium text-fg-neutral"><span className="block truncate" title={r.policy}>{r.policy}</span></td>
                      <td className="py-3 px-4 text-xs font-mono">
                        <span className="block truncate" title={r.selector ? r.selector : `${r.kind}/${r.name}`} data-testid="policy-report-resource">
                          {r.kind && <span className="text-fg-neutral-muted">{r.kind}/</span>}
                          {r.name || r.selector || '-'}
                        </span>
                      </td>
                      <td className="col-low py-3 px-4 text-xs font-mono whitespace-nowrap" title={r.namespace}>{r.namespace || '-'}</td>
                      <td className="py-3 px-4 text-xs text-fg-neutral"><span className="block truncate" title={r.message} data-testid="policy-report-message">{r.message || '-'}</span></td>
                      <td className="col-optional py-3 px-4 text-xs">{r.severity || '-'}</td>
                      <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate" title={r.rule}>{r.rule || '-'}</span></td>
                      <td className="col-low py-3 px-4 text-xs font-mono whitespace-nowrap" title={r.timestamp ? utcTitle(r.timestamp) : undefined}>{r.timestamp ? formatTime(r.timestamp) : '-'}</td>
                    </tr>
                    )
                  })}
                  {isLoading && <TableSkeletonRows columns={columnCount} label={t('common.loading')} />}
                  {isError && (
                    <TableEmptyRow colSpan={columnCount} resource="policyreports">
                      <span data-testid="policy-reports-load-error">{tr('policyReports.loadError', 'Could not load the policy reports. Try again.')}</span>
                      {errorDetail && <span className="block mt-1 text-xs text-fg-neutral-subtle break-words">{errorDetail}</span>}
                    </TableEmptyRow>
                  )}
                  {rowCount === 0 && !isLoading && !isError && (
                    <TableEmptyRow colSpan={columnCount} resource="policyreports" searching={!!search} />
                  )}
                </TableBody>
                <TableFillerRows count={rowsPerPage - Math.min(rowCount - (currentPage - 1) * rowsPerPage, rowsPerPage)} columnCount={columnCount} />
              </Table>
            </div>
            <ListPager columnsId={`security/policy-reports/${tab}`} currentPage={currentPage} totalPages={totalPages} total={rowCount} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
          </Card>
        </>
      )}
    </PageShell>
  )
}
