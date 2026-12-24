import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type JobInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useWritesRefusedIn } from '@/hooks/useCanCreate'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from 'lucide-react'
import {
  parseAgeSeconds,
  computeJobStatus,
  jobChatNotes,
  jobChatStats,
  jobDurationSeconds,
  jobNeedsALook,
  type SortKey,
} from './jobs/jobHelpers'
import { applyJobWatchEvent } from './jobs/jobWatchNormalize'
import { JobFilters } from './jobs/JobFilters'
import { JobTable } from './jobs/JobTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { bulkScope, noReread, useBulkList, workloadTarget } from '../useBulkList'
import { StatCards } from '@/components/StatCards'
import { useStateParam } from '@/hooks/useStateParam'
import { JOB_STATES, rowsInState, stateCounts, stateIds } from './stateCards'

export default function Jobs() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [stateFilter, setStateFilter] = useStateParam(stateIds(JOB_STATES))
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { data: jobs, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['workloads', 'jobs', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllJobs(false)
        : api.getJobs(selectedNamespace, false)
    )),
  })
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.job.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['workloads', 'jobs', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/apis/batch/v1/jobs'
      : `/apis/batch/v1/namespaces/${selectedNamespace}/jobs`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyJobWatchEvent(prev as JobInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const normalizedJobs = useMemo(
    () => (Array.isArray(jobs) ? jobs.map((job) => ({ ...job, status: computeJobStatus(job) })) : []),
    [jobs],
  )

  const filteredJobs = useMemo(() => {
    if (!searchQuery.trim()) return normalizedJobs
    const q = searchQuery.toLowerCase()
    return normalizedJobs.filter((job) => {
      const containers = (job.containers || []).join(',')
      const images = (job.images || []).join(',')
      return job.name.toLowerCase().includes(q)
        || job.namespace.toLowerCase().includes(q)
        || job.status.toLowerCase().includes(q)
        || containers.toLowerCase().includes(q)
        || images.toLowerCase().includes(q)
    })
  }, [normalizedJobs, searchQuery])

  // the cards count the searched rows before a state is applied; the filter a pressed card makes is the same function
  const summary = useMemo(() => {
    const counts = stateCounts(filteredJobs, JOB_STATES)
    return { total: filteredJobs.length, completed: counts.completed, running: counts.running, suspended: counts.suspended, failed: counts.failed }
  }, [filteredJobs])
  const cards = countsOf(jobs, summary)
  const stateJobs = useMemo(() => rowsInState(filteredJobs, JOB_STATES, stateFilter), [filteredJobs, stateFilter])

  const sortedJobs = useMemo(() => {
    if (!sortKey) return stateJobs
    const list = [...stateJobs]

    const getValue = (job: JobInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return job.name
        case 'completions':
          return Number(job.succeeded || 0)
        case 'status':
          return job.status || ''
        case 'duration':
          return jobDurationSeconds(job) ?? -1
        case 'containers':
          return (job.containers || []).join(',')
        case 'images':
          return (job.images || []).join(',')
        case 'age':
          return parseAgeSeconds(job.created_at)
        default:
          return ''
      }
    }

    list.sort((a, b) => {
      const av = getValue(a)
      const bv = getValue(b)
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av
      }
      return sortDir === 'asc'
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av))
    })

    return list
  }, [stateJobs, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedJobs.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedJobs.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedJobs = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedJobs.slice(start, start + rowsPerPage)
  }, [sortedJobs, currentPage, rowsPerPage])

  const bulk = useBulkList<JobInfo>({
    kind: 'Job',
    scope: bulkScope(searchQuery.trim(), selectedNamespaces, stateFilter),
    rows: sortedJobs,
    complete: Array.isArray(jobs),
    pageRows: pagedJobs,
    target: workloadTarget,
    reread: noReread,
  })

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(jobs)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const stats = jobChatStats(filteredJobs)
    const prefix = stats.failed > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}${nsLabel} Job: ${stats.total} (completed ${stats.completed}, running ${stats.running}, suspended ${stats.suspended}, failed ${stats.failed})`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, state: stateFilter ?? undefined },
        stats,
        ...bulk.chat,
        ...summarizeList(pagedJobs as unknown as Record<string, unknown>[], {
          total: sortedJobs.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'completions', 'completions_text', 'active', 'succeeded', 'failed', 'status', 'duration_seconds'],
          filterProblematic: (j) => jobNeedsALook(j as unknown as JobInfo),
          interpret: (items) => jobChatNotes(items as unknown as JobInfo[]),
          linkBuilder: (j) => {
            const job = j as unknown as JobInfo
            return buildResourceLink('Job', job.namespace, job.name)
          },
        }),
      },
    }
  }, [jobs, filteredJobs, pagedJobs, sortedJobs.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, stateFilter, bulk.chat])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['workloads', 'jobs', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllJobs(true)
      : api.getJobs(selectedNamespace, true)))

  const createJobYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: batch/v1
kind: Job
metadata:
  name: sample-job
  namespace: ${ns}
spec:
  completions: 1
  parallelism: 1
  backoffLimit: 1
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: sample
          image: busybox:1.36
          command: ["sh", "-c", "echo hello from job && sleep 3"]
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('jobs.title', 'Jobs')}</h1>
          <p className="mt-2 text-slate-400">{tr('jobs.subtitle', 'Inspect and manage Jobs across namespaces.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('jobs.create', 'Create Job')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('jobs.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('jobs.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <JobFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('jobs.searchPlaceholder', 'Search jobs by name, namespace, status, container or image...')}
        allNamespacesLabel={tr('jobs.allNamespaces', 'All namespaces')}
      />

      <StatCards
        cards={[
          { state: null, label: tr('jobs.stats.total', 'Total'), value: cards.total, labelClass: 'text-slate-400' },
          { state: 'completed', label: tr('jobs.stats.completed', 'Completed'), value: cards.completed, labelClass: 'text-emerald-300' },
          { state: 'running', label: tr('jobs.stats.running', 'Running'), value: cards.running, labelClass: 'text-emerald-300' },
          // yellow as a suspended Job's badge-warning
          { state: 'suspended', label: tr('jobs.stats.suspended', 'Suspended'), value: cards.suspended, labelClass: 'text-yellow-300' },
          { state: 'failed', label: tr('jobs.stats.failed', 'Failed'), value: cards.failed, labelClass: 'text-red-300' },
        ]}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid grid-cols-2 lg:grid-cols-5 gap-x-0 gap-y-1 rounded-lg border border-slate-700/70 bg-slate-800 shrink-0"
        testId="jobs-stat-cards"
      />

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('jobs.matchCount', '{{count}} job{{suffix}} match.', {
            count: filteredJobs.length,
            suffix: filteredJobs.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {bulk.bar}

      <JobTable
        bulk={bulk.column}
        pagedJobs={pagedJobs}
        sortedJobsLength={sortedJobs.length}
        isLoading={isLoading}
        showNamespaceColumn={showNamespaceColumn}
        sortKey={sortKey}
        setSortKey={setSortKey}
        sortDir={sortDir}
        setSortDir={setSortDir}
        currentPage={currentPage}
        setCurrentPage={setCurrentPage}
        searching={!!searchQuery.trim()}
        totalPages={totalPages}
        rowsPerPage={rowsPerPage}
        tableContainerRef={tableContainerRef}
        tableBodyRef={tableBodyRef}
        theadRef={theadRef}
        firstRowRef={firstRowRef}
        openDetail={openDetail}
        tr={tr}
      />

      {bulk.dialog}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('jobs.createTitle', 'Create Job from YAML')}
          initialYaml={createJobYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['workloads', 'jobs'] })
          }}
        />
      )}
    </div>
  )
}
