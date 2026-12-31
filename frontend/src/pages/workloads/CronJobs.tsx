import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type CronJobInfo } from '@/services/api'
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
import { Plus, RefreshCw } from '@/components/ui/icons'
import {
  parseAgeSeconds,
  type SortKey,
} from './cronjobs/cronJobHelpers'
import { applyCronJobWatchEvent } from './cronjobs/cronJobWatchNormalize'
import { CronJobFilters } from './cronjobs/CronJobFilters'
import { CronJobTable } from './cronjobs/CronJobTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { useAppFilter } from '@/hooks/useAppFilter'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { StatCards } from '@/components/ui/Stat'
import { useStateParam } from '@/hooks/useStateParam'
import { CRONJOB_STATES, rowsInState, stateCounts, stateIds } from './stateCards'
import { PageHead } from '@/components/ui/PageHead'
import { ActionButton } from '@/components/ui/ActionButton'

export default function CronJobs() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [stateFilter, setStateFilter] = useStateParam(stateIds(CRONJOB_STATES))
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { data: listed, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['workloads', 'cronjobs', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllCronJobs(false)
        : api.getCronJobs(selectedNamespace, false)
    )),
  })
  const appFilter = useAppFilter('cronjobs', { namespace: selectedNamespace, rows: listed, listKey: ['workloads', 'cronjobs', selectedNamespace] })
  const cronjobs = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.cronjob.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['workloads', 'cronjobs', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/apis/batch/v1/cronjobs'
      : `/apis/batch/v1/namespaces/${selectedNamespace}/cronjobs`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyCronJobWatchEvent(prev as CronJobInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredCronJobs = useMemo(() => {
    if (!Array.isArray(cronjobs)) return [] as CronJobInfo[]
    if (!searchQuery.trim()) return cronjobs
    const q = searchQuery.toLowerCase()
    return cronjobs.filter((cronjob) => {
      const containersText = (cronjob.containers || []).join(',')
      const imagesText = (cronjob.images || []).join(',')
      return cronjob.name.toLowerCase().includes(q)
        || cronjob.namespace.toLowerCase().includes(q)
        || cronjob.schedule.toLowerCase().includes(q)
        || String(cronjob.concurrency_policy || '').toLowerCase().includes(q)
        || containersText.toLowerCase().includes(q)
        || imagesText.toLowerCase().includes(q)
    })
  }, [cronjobs, searchQuery])

  // the cards count the searched rows before a state is applied (a CronJob can be in more than one card); the filter a pressed card makes is the same function
  const summary = useMemo(() => {
    const counts = stateCounts(filteredCronJobs, CRONJOB_STATES)
    return { total: filteredCronJobs.length, active: counts.active, suspended: counts.suspended, scheduled: counts.scheduled }
  }, [filteredCronJobs])
  const cards = countsOf(cronjobs, summary)
  const stateCronJobs = useMemo(() => rowsInState(filteredCronJobs, CRONJOB_STATES, stateFilter), [filteredCronJobs, stateFilter])

  const sortedCronJobs = useMemo(() => {
    if (!sortKey) return stateCronJobs
    const list = [...stateCronJobs]

    const getValue = (cronjob: CronJobInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return cronjob.name
        case 'schedule':
          return cronjob.schedule
        case 'suspend':
          return cronjob.suspend ? 1 : 0
        case 'active':
          return cronjob.active || 0
        case 'lastSchedule':
          return cronjob.last_schedule_time ? new Date(cronjob.last_schedule_time).getTime() : 0
        case 'containers':
          return (cronjob.containers || []).join(',')
        case 'images':
          return (cronjob.images || []).join(',')
        case 'age':
          return parseAgeSeconds(cronjob.created_at)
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
  }, [stateCronJobs, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedCronJobs.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedCronJobs.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, stateFilter, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const pagedCronJobs = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedCronJobs.slice(start, start + rowsPerPage)
  }, [sortedCronJobs, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(cronjobs)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = cronjobs.length
    const suspended = cronjobs.filter((c) => c.suspend).length
    const active = cronjobs.filter((c) => c.active > 0).length
    return {
      source: 'base' as const,
      summary: `${nsLabel} CronJob: ${total} (running ${active}, suspended ${suspended})`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters, state: stateFilter ?? undefined },
        ...appFilter.ai.data,
        stats: { total, active, suspended },
        ...summarizeList(pagedCronJobs as unknown as Record<string, unknown>[], {
          total: sortedCronJobs.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'schedule', 'suspend', 'active', 'last_schedule_time', 'last_successful_time'],
          linkBuilder: (c) => {
            const cj = c as unknown as CronJobInfo
            return buildResourceLink('CronJob', cj.namespace, cj.name)
          },
        }),
      },
    }
  }, [cronjobs, pagedCronJobs, sortedCronJobs.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, stateFilter, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['workloads', 'cronjobs', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllCronJobs(true)
      : api.getCronJobs(selectedNamespace, true))))

  const createCronJobYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: batch/v1
kind: CronJob
metadata:
  name: sample-cronjob
  namespace: ${ns}
spec:
  schedule: "*/5 * * * *"
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: sample
              image: busybox:1.36
              command: ["sh", "-c", "date; echo hello from cronjob"]
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead className="items-center shrink-0"
        title={tr('cronjobs.title', 'CronJobs')}
        description={tr('cronjobs.subtitle', 'Inspect and manage CronJobs across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}>
              <Plus className="w-4 h-4" />
              {tr('cronjobs.create', 'Create CronJob')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            loading={isRefreshing}
            title={tr('cronjobs.refreshTitle', 'Force refresh')}>
            <RefreshCw className="w-4 h-4" />
            {tr('cronjobs.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <CronJobFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('cronjobs.searchPlaceholder', 'Search cronjobs by name, namespace, schedule, concurrency policy, container or image…')}
        allNamespacesLabel={tr('cronjobs.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <StatCards
        cards={[
          { state: null, label: tr('cronjobs.stats.total', 'Total'), value: cards.total, labelClass: 'text-fg-neutral-muted' },
          { state: 'active', label: tr('cronjobs.stats.active', 'Active'), value: cards.active, labelClass: 'text-fg-positive-contrast' },
          // yellow as a suspended CronJob's badge and the Jobs list's Suspended card
          { state: 'suspended', label: tr('cronjobs.stats.suspended', 'Suspended'), value: cards.suspended, labelClass: 'text-fg-warning-contrast' },
          { state: 'scheduled', label: tr('cronjobs.stats.scheduled', 'Scheduled'), value: cards.scheduled, labelClass: 'text-fg-neutral-muted' },
        ]}
        active={stateFilter}
        onPick={setStateFilter}
        className="grid grid-cols-2 md:grid-cols-4 shrink-0"
        testId="cronjobs-stat-cards"
      />

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('cronjobs.matchCount', '{{count}} cronjob{{suffix}} match.', {
            count: filteredCronJobs.length,
            suffix: filteredCronJobs.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <CronJobTable
          pagedCronJobs={pagedCronJobs}
          sortedCronJobsLength={sortedCronJobs.length}
          isLoading={isLoading || appFilter.reading}
          showNamespaceColumn={showNamespaceColumn}
          sortKey={sortKey}
          setSortKey={setSortKey}
          sortDir={sortDir}
          setSortDir={setSortDir}
          currentPage={currentPage}
          setCurrentPage={setCurrentPage}
          searching={!!searchQuery.trim() || !!appFilter.app}
          totalPages={totalPages}
          rowsPerPage={rowsPerPage}
          tableContainerRef={tableContainerRef}
          tableBodyRef={tableBodyRef}
          theadRef={theadRef}
          firstRowRef={firstRowRef}
          openDetail={openDetail}
          tr={tr}
        />
      )}

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('cronjobs.createTitle', 'Create CronJob from YAML')}
          initialYaml={createCronJobYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['workloads', 'cronjobs'] })
          }}
        />
      )}
    </div>
  )
}
