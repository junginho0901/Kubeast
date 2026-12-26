import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueries } from '@tanstack/react-query'
import { Database, Pencil, Eye } from '@/components/ui/icons'
import { ActionButton, LinkActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { Tabs } from '@/components/ui/Tabs'
import { RefreshFailure } from '@/components/RefreshFailure'
import ClusterMark from '@/components/ClusterMark'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePermission } from '@/hooks/usePermission'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { failureOf } from '@/hooks/useRefresh'
import { useModulesOn } from '@/modules/useModulesOn'
import { clusterAlertingApi, type ClusterAlertingSettings } from '@/services/api/clusterAlerting'
import { clusterStoresApi, type ClusterStore } from '@/services/api/clusterStores'
import type { ClusterMeta } from '@/services/api/clusters'
import { healthDotClass } from '@/utils/clusterHealth'
import { failureText } from '@/utils/failureText'
import { pageOf } from '@/utils/listPages'
import NotFound from '@/pages/NotFound'
import ClusterAlerting from './ClusterAlerting'
import { AM_TARGET_TEXT, WRITE_TARGET_TEXT, alertingKey } from './clusterAlertingForm'

// Admin → Data sources (chart alerting.mode b only; in the other modes there is no such screen): for each cluster the
// person reaches, the stores it reads (with the dashboards module) and where Kubeast writes its alert rules and
// receivers. Only the rows on screen are read, and nothing on a timer.
export default function DataSources() {
  const features = useClusterFeatures()
  if (features.isPlaceholderData) return null
  if (features.isError && !features.data) return <RefreshFailure failure={failureOf(features.error, features.errorUpdatedAt)} />
  if (features.data?.alerting?.mode !== 'b') return <NotFound />
  return <DataSourcesScreen />
}

const SIGNALS = ['metrics', 'logs', 'traces', 'profiles'] as const
const SIGNAL_TEXT: Record<(typeof SIGNALS)[number], [string, string]> = {
  metrics: ['nav.metrics', 'Metrics'],
  logs: ['nav.logs', 'Logs'],
  traces: ['nav.traces', 'Traces'],
  profiles: ['nav.profiles', 'Profiles'],
}

type View = 'stores' | 'alerting'

function DataSourcesScreen() {
  const { t } = useTranslation()
  const tr = (k: string, d: string, opts?: Record<string, unknown>) => t(k, { defaultValue: d, ...opts })
  // the Stores window, and so this table, belongs to the dashboards module
  const storesOn = useModulesOn().names.includes('dashboards')
  const canEdit = usePermission().has('admin.clusters.update')
  const list = useClusterList()
  const clusters = list.data ?? []
  const [chosen, setChosen] = useState<View>('stores')
  const view: View = storesOn ? chosen : 'alerting'
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()
  const found = q ? clusters.filter((c) => c.display_name.toLowerCase().includes(q)) : clusters
  const [page, setPage] = useState(1)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: `${list.isLoading}:${found.length}:${view}` })
  const shown = pageOf(found, page, rowsPerPage)
  const [editing, setEditing] = useState<ClusterMeta | null>(null)

  // one read a row shown, of the table shown
  const stores = useQueries({
    queries: view === 'stores' ? shown.rows.map((c) => ({ queryKey: ['cluster-stores', c.id], queryFn: () => clusterStoresApi.list(c.id), staleTime: 30_000 })) : [],
  })
  const targets = useQueries({
    queries: view === 'alerting' ? shown.rows.map((c) => ({ queryKey: alertingKey(c.id), queryFn: () => clusterAlertingApi.get(c.id), staleTime: 30_000 })) : [],
  })

  const columns = view === 'stores' ? SIGNALS.length + 3 : 8
  const dash = '-'

  const storeCell = (items: ClusterStore[], signal: string) => {
    const of = items.filter((s) => s.signal === signal)
    return of.length === 0 ? dash : of.map((s) => (
      <span key={s.name} className="block whitespace-nowrap">
        {s.display_name || s.name}
        {s.is_default && <Badge className="ml-1.5">{tr('cluster.stores.default', 'Default')}</Badge>}
      </span>
    ))
  }

  // a row whose read has not answered, or failed, says so in place of its cells: never "none"
  const waiting = (span: number, read: { error: unknown; isError: boolean } | undefined) => (
    <td colSpan={span} className={`px-2.5 py-3 break-words ${read?.isError ? 'text-fg-critical' : 'text-fg-neutral-muted'}`}>
      {read?.isError ? failureText(read.error) : tr('common.loading', 'Loading…')}
    </td>
  )

  // a row drawn from an earlier read says that the last one failed
  const stale = (read: { data: unknown; error: unknown; isError: boolean } | undefined) => (read?.isError && read.data ? (
    <span className="block text-xs text-fg-critical whitespace-normal break-words">{failureText(read.error)}</span>
  ) : null)

  const targetCells = (s: ClusterAlertingSettings) => (
    <>
      <td className="px-2.5 py-3 whitespace-nowrap">{WRITE_TARGET_TEXT[s.write_target] ? tr(...WRITE_TARGET_TEXT[s.write_target]) : s.write_target}</td>
      <td className="px-2.5 py-3">{s.rule_namespace || dash}</td>
      <td className="px-2.5 py-3 break-all">{s.rule_label_key ? `${s.rule_label_key}=${s.rule_label_value}` : dash}</td>
      <td className="px-2.5 py-3 whitespace-nowrap">{AM_TARGET_TEXT[s.am_target] ? tr(...AM_TARGET_TEXT[s.am_target]) : s.am_target}</td>
      <td className="px-2.5 py-3">{s.am_namespace || dash}</td>
    </>
  )

  const row = (c: ClusterMeta, i: number): ReactNode => (
    <tr key={c.id} ref={i === 0 ? firstRowRef : undefined} className="text-fg-neutral">
      <td className="px-2.5 py-3 whitespace-nowrap">
        {c.display_name}<ClusterMark mark={c.display_mark} className="ml-2 align-middle" />
        {stale(view === 'stores' ? stores[i] : targets[i])}
      </td>
      <td className="px-2.5 py-3 whitespace-nowrap">
        <span className="inline-flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${healthDotClass(c.health_status)}`} />
          {c.health_status ? tr(`cluster.admin.healthValue.${c.health_status}`, c.health_status) : dash}
        </span>
      </td>
      {view === 'stores'
        ? (stores[i]?.data ? SIGNALS.map((s) => <td key={s} className="px-2.5 py-3">{storeCell(stores[i].data?.items ?? [], s)}</td>) : waiting(SIGNALS.length, stores[i]))
        : (targets[i]?.data ? targetCells(targets[i].data) : waiting(5, targets[i]))}
      <td className="px-2.5 py-3 text-right">
        {view === 'stores' ? (
          <LinkActionButton size="xsmall" data-testid={`data-sources-stores-${c.id}`} to={`/admin/clusters?stores=${encodeURIComponent(c.id)}`}>
            <Database className="w-3.5 h-3.5" />
            {tr('cluster.admin.stores', 'Stores')}
          </LinkActionButton>
        ) : (
          <ActionButton size="xsmall" data-testid={`data-sources-alerting-${c.id}`} onClick={() => setEditing(c)}>
            {canEdit ? <Pencil className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {canEdit ? tr('cluster.admin.edit', 'Edit') : tr('dataSources.view', 'View')}
          </ActionButton>
        )}
      </td>
    </tr>
  )

  const tabs = [
    { value: 'stores' as const, label: tr('dataSources.tab.stores', 'Cluster stores'), testId: 'data-sources-tab-stores' },
    { value: 'alerting' as const, label: tr('dataSources.tab.alerting', 'Alerting targets'), testId: 'data-sources-tab-alerting' },
  ]
  const searchText = tr('dataSources.searchPlaceholder', 'Search clusters by name…')

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={<span className="flex items-center gap-2"><Database className="w-6 h-6 text-fg-neutral-muted" />{tr('nav.dataSources', 'Data sources')}</span>}
        description={tr('dataSources.subtitle', 'What each cluster you have access to reads and writes.')}
      />

      <RefreshFailure failure={clusters.length ? failureOf(list.error, list.errorUpdatedAt) : null} />

      {storesOn && <Tabs className="shrink-0" aria-label={tr('nav.dataSources', 'Data sources')} value={view} onValueChange={(v) => { setChosen(v); setPage(1) }} tabs={tabs} />}

      <SearchInput size="small" value={search} onValueChange={(v) => { setSearch(v); setPage(1) }} placeholder={searchText} aria-label={searchText} data-testid="data-sources-search" className="shrink-0" />

      <Card {...{ ref: containerRef }} fill padding="none" className="overflow-hidden">
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <Table data-testid={`data-sources-table-${view}`} minWidth={820}>
            <TableHead ref={theadRef}>
              <tr>
                <Th className="!px-2.5">{tr('cluster.admin.name', 'Name')}</Th>
                <Th className="!px-2.5">{tr('dataSources.cluster', 'Cluster')}</Th>
                {view === 'stores'
                  ? SIGNALS.map((s) => <Th key={s} className="!px-2.5">{tr(...SIGNAL_TEXT[s])}</Th>)
                  : [
                    ['dataSources.field.writeTarget', 'Rules'], ['dataSources.field.ruleNamespace', 'Rule namespace'], ['dataSources.field.ruleLabel', 'Rule label'],
                    ['dataSources.field.amTarget', 'Receivers'], ['dataSources.field.amNamespace', 'Receiver namespace'],
                  ].map(([k, d]) => <Th key={k} className="!px-2.5">{tr(k, d)}</Th>)}
                <Th align="right" className="!px-2.5">{tr('cluster.admin.actions', 'Actions')}</Th>
              </tr>
            </TableHead>
            <TableBody>
              {list.isLoading && <TableSkeletonRows columns={columns} label={tr('common.loading', 'Loading…')} />}
              {!list.isLoading && clusters.length === 0 && (
                <TableEmptyRow colSpan={columns} resource="admin-data-sources" error={list.error} onRetry={() => void list.refetch()}>
                  {list.error ? undefined : tr('dataSources.empty', 'No clusters. Only clusters you have access to are listed here.')}
                </TableEmptyRow>
              )}
              {clusters.length > 0 && found.length === 0 && <TableEmptyRow colSpan={columns} resource="admin-data-sources" searching />}
              {shown.rows.map(row)}
            </TableBody>
            <TableFillerRows count={rowsPerPage - shown.rows.length} columnCount={columns} />
          </Table>
        </div>
        <ListPager columnsId={`admin/data-sources/${view}`} currentPage={shown.page} totalPages={shown.pages} total={found.length} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="data-sources-pager" />
      </Card>

      {editing && <ClusterAlerting cluster={editing} canEdit={canEdit} onClose={() => setEditing(null)} />}
    </PageShell>
  )
}
