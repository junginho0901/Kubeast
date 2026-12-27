import { useEffect, useState, useId } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { Plus, Trash2, Activity, Server, Pencil, Users, Database, ClipboardCheck } from '@/components/ui/icons'

import { useCluster } from '@/contexts/ClusterContext'

import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ListPager } from '@/components/ui/TablePagination'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { pageOf } from '@/utils/listPages'
import { clustersApi, type ClusterMeta, type ConnectionResult } from '@/services/api/clusters'
import RegisterClusterDialog from './RegisterClusterDialog'
import EditClusterDialog from './EditClusterDialog'
import ClusterAccessModal from './ClusterAccessModal'
import ClusterStores from './ClusterStores'
import ClusterCheck from './ClusterCheck'
import { canCheck, clusterToCheck } from './clusterCheckView'
import { clusterWrites } from './clusterStoresService'
import { usePermission } from '@/hooks/usePermission'
import { useModulesOn } from '@/modules/useModulesOn'
import { healthChecked, testOutcome, type TestOutcome } from './clusterTest'
import { healthDotClass } from '@/utils/clusterHealth'
import { failureText } from '@/utils/failureText'
import { RefreshFailure } from '@/components/RefreshFailure'
import { failureOf } from '@/hooks/useRefresh'
import { clustersMatching } from './adminListSearch'
import ClusterMark from '@/components/ClusterMark'
import { announceCreated, announceDeleted, announceDone } from '@/services/createdNoticeStore'

// Admin > Clusters (step 11): list every registered cluster with register /
// connection-test / delete. Registration & deletion are rollout-free, so the
// picker (clusters-accessible) is invalidated right after to reflect changes.
// The page is as high as the screen; the table pages the clusters, as many as
// fit (or the footer's fixed choice), and the search reads every cluster.
const CLUSTER_COLUMNS = 6

export default function AdminClusters() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const queryClient = useQueryClient()

  const [registerOpen, setRegisterOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ClusterMeta | null>(null)
  const questionId = useId()
  const [editTarget, setEditTarget] = useState<ClusterMeta | null>(null)
  const [accessTarget, setAccessTarget] = useState<ClusterMeta | null>(null)
  const [storesTarget, setStoresTarget] = useState<ClusterMeta | null>(null)
  const [checkTarget, setCheckTarget] = useState<ClusterMeta | null>(null)
  // the Check route asks for registering or editing clusters, so the button shows for those who hold one of them
  const { has } = usePermission()
  const checkOn = canCheck(has)
  // the buttons that write show for the permissions their routes ask; the list and the Test button need only the list
  const writes = clusterWrites(has)
  // the id of a cluster just registered from the CLI tab, whose Check opens once the list holds it
  const [checkAfter, setCheckAfter] = useState<string | null>(null)
  // the stores screen belongs to the dashboards module: off, the page is the 0.8.4 one
  const storesOn = useModulesOn().names.includes('dashboards')
  const { currentCluster } = useCluster()
  const location = useLocation()
  const navigate = useNavigate()
  const [testResults, setTestResults] = useState<Record<string, TestOutcome>>({})
  const [testing, setTesting] = useState<Record<string, boolean>>({})

  const { data: clusters = [], isLoading, error: listError, errorUpdatedAt, refetch: readAgain } = useQuery({
    queryKey: ['clusters-all'],
    queryFn: () => clustersApi.listClusters(false),
    staleTime: 30_000,
  })

  // the API server a row shows
  const shownApiServer = (c: ClusterMeta) => c.api_server_url || (c.is_self_cluster ? tr('cluster.admin.inCluster', 'In-cluster') : '-')
  const [search, setSearch] = useState('')
  const found = clustersMatching(clusters, search, shownApiServer)
  const [page, setPage] = useState(1)
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: `${isLoading}:${found.length}` })
  const shown = pageOf(found, page, rowsPerPage)
  // the menu's Data sources line comes here as #stores: the window of the chosen cluster is open at once; with none chosen (or one the list lacks) the list stands as it is
  // ?stores=<id> (the Data sources screen) names the cluster itself, and leaves the chosen one as it is
  const asked = new URLSearchParams(location.search).get('stores')
  const wanted = asked ?? (location.hash === '#stores' ? currentCluster : null)
  const fromMenu = storesOn && wanted ? (clusters.find((c) => c.id === wanted) ?? null) : null
  const shownStores = storesTarget ?? fromMenu
  // #stores the menu line pushed is a history entry of its own, whichever screen it was pressed on: closing goes back over it, to that screen. A #stores that was the entry itself (a reload, a typed address) is replaced.
  const navigationType = useNavigationType()

  useEffect(() => {
    const registered = clusterToCheck(checkAfter, clusters)
    if (!registered) return
    setCheckTarget(registered)
    setCheckAfter(null)
  }, [checkAfter, clusters])

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['clusters-all'] })
    queryClient.invalidateQueries({ queryKey: ['clusters-accessible'] })
    // saved label names change what /cluster/features says
    queryClient.invalidateQueries({ queryKey: ['cluster-features'] })
  }

  const deleteMutation = useMutation({
    mutationFn: (id: string) => clustersApi.deleteCluster(id),
    onSuccess: () => {
      if (deleteTarget) announceDeleted(window.location.pathname, { kind: 'Cluster', name: deleteTarget.display_name })
      setDeleteTarget(null)
      refresh()
    },
  })

  const runTest = async (id: string) => {
    setTesting((p) => ({ ...p, [id]: true }))
    let res: ConnectionResult | null = null
    let err: unknown = null
    try {
      res = await clustersApi.testCluster(id)
    } catch (e) {
      err = e
    }
    const outcome = testOutcome(res, err, new Date().toISOString())
    // read the list again: the Health column is the health the test wrote
    await queryClient.refetchQueries({ queryKey: ['clusters-all'], exact: true })
    queryClient.invalidateQueries({ queryKey: ['clusters-accessible'] })
    setTestResults((p) => ({ ...p, [id]: outcome }))
    setTesting((p) => ({ ...p, [id]: false }))
  }

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={<span className="flex items-center gap-2"><Server className="w-6 h-6 text-fg-neutral-muted" />{tr('cluster.admin.title', 'Clusters')}</span>}
        description={tr('cluster.admin.subtitle', 'Register and manage the clusters this platform connects to.')}
        actions={writes.register && (
          <ActionButton variant="brandSolid" data-testid="register-cluster-btn" onClick={() => setRegisterOpen(true)}>
            <Plus className="w-4 h-4" />
            {tr('cluster.admin.register', 'Register cluster')}
          </ActionButton>
        )}
      />

      <RefreshFailure failure={clusters.length ? failureOf(listError, errorUpdatedAt) : null} />

      <SearchInput size="small"
        value={search}
        onValueChange={(v) => { setSearch(v); setPage(1) }}
        placeholder={tr('cluster.admin.searchPlaceholder', 'Search clusters by name, API server or creator…')}
        aria-label={tr('cluster.admin.searchPlaceholder', 'Search clusters by name, API server or creator…')}
        data-testid="clusters-search"
        className="shrink-0"
      />

      <Card {...{ ref: containerRef }} fill padding="none" className="overflow-hidden">
        {/* Horizontal scroll so the action buttons (Test/Access/Edit/Delete) are
            never clipped on a narrow / portrait viewport. */}
        <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table data-testid="clusters-table" minWidth={820}>
          <TableHead ref={theadRef}>
            <tr>
              <Th className="!px-2.5">{tr('cluster.admin.name', 'Name')}</Th>
              <Th className="!px-2.5">{tr('cluster.admin.mode', 'Mode')}</Th>
              <Th className="!px-2.5">{tr('cluster.admin.apiServer', 'API server')}</Th>
              <Th className="!px-2.5">{tr('cluster.admin.health', 'Health')}</Th>
              <Th className="!px-2.5">{tr('cluster.admin.createdBy', 'Created by')}</Th>
              <Th align="right" className="!px-2.5">{tr('cluster.admin.actions', 'Actions')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {isLoading && (
              <TableSkeletonRows columns={CLUSTER_COLUMNS} label={t('common.loading', { defaultValue: 'Loading…' })} />
            )}
            {!isLoading && clusters.length === 0 && <TableEmptyRow colSpan={CLUSTER_COLUMNS} resource="admin-clusters" error={listError} onRetry={() => void readAgain()} />}
            {clusters.length > 0 && found.length === 0 && <TableEmptyRow colSpan={CLUSTER_COLUMNS} resource="admin-clusters" searching />}
            {shown.rows.map((c, idx) => {
              const tested = testResults[c.id]
              const testedText = tested
                ? `${tested.healthy ? tr('cluster.admin.testPassed', 'Test passed') : tr('cluster.admin.testFailed', 'Test failed')}${tested.detail ? `: ${tested.detail}` : ''}`
                : ''
              const checked = healthChecked(c.last_healthcheck_at)
              // no badge, no line: an empty one would push the address up from the other columns
              const hasBadges = Boolean(c.prometheus_url || c.prometheus_service || c.log_search_url || c.log_search_service)
              return (
                <tr key={c.id} ref={idx === 0 ? firstRowRef : undefined} className="text-fg-neutral">
                  <td className="px-2.5 py-3 whitespace-nowrap text-fg-neutral">
                    {c.display_name}
                    <ClusterMark mark={c.display_mark} className="ml-2 align-middle" />
                    {c.is_self_cluster && (
                      <Badge className="ml-2">self</Badge>
                    )}
                  </td>
                  <td className="px-2.5 py-3 text-fg-neutral" title={c.mode}>{tr(`cluster.admin.modeValue.${c.mode}`, c.mode)}</td>
                  <td className="px-2.5 py-3 text-fg-neutral max-w-28 xl:max-w-[15rem] min-[1800px]:max-w-[320px]">
                    <span className="block truncate" title={c.api_server_url || undefined}>{shownApiServer(c)}</span>
                    {hasBadges && (
                      <span className="mt-1 flex min-h-5 flex-wrap gap-1" data-testid={`cluster-badges-${c.id}`}>
                      {c.prometheus_url && (
                        <Badge title={c.prometheus_url} data-testid="cluster-prometheus-external">
                          {tr('cluster.admin.prometheusExternal', 'Prometheus: external')}
                        </Badge>
                      )}
                      {!c.prometheus_url && c.prometheus_service && (
                        <Badge title={c.prometheus_service} data-testid="cluster-prometheus-service">
                          {tr('cluster.admin.prometheusService', 'Prometheus: Service set')}
                        </Badge>
                      )}
                      {(c.log_search_url || c.log_search_service) && (
                        <Badge title={c.log_search_url || c.log_search_service} data-testid="cluster-logsearch-own">
                          {tr('cluster.admin.logSearchOwn', 'Log search: own store')}
                        </Badge>
                      )}
                    </span>
                    )}
                  </td>
                  <td className="px-2.5 py-3">
                    <span className="inline-flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full ${healthDotClass(c.health_status)}`} />
                      <span className="text-fg-neutral">
                        {c.health_status ? tr(`cluster.admin.healthValue.${c.health_status}`, c.health_status) : '-'}
                      </span>
                    </span>
                    {checked && (
                      <span className="block mt-0.5 text-xs text-fg-neutral-subtle whitespace-nowrap" title={checked.title} data-testid={`cluster-health-checked-${c.id}`}>
                        {t('cluster.admin.healthChecked', { defaultValue: 'Checked {{time}}', time: checked.text })}
                      </span>
                    )}
                    <span role="status" className="block" data-testid={`cluster-test-result-${c.id}`}>
                      {tested && (
                        <span
                          className={`block mt-0.5 text-xs break-words max-w-[260px] ${tested.healthy ? 'text-fg-positive' : 'text-fg-critical'}`}
                          title={`${testedText}\n${healthChecked(tested.at)?.text ?? ''}`}
                        >
                          {testedText}
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-2.5 py-3 text-fg-neutral">
                    {c.created_by || '-'}
                  </td>
                  <td className="px-2.5 py-3">
                    {/* wraps on a narrow screen, so the buttons stay in the card instead of behind its sideways scroll */}
                    <div className="flex min-w-64 flex-wrap items-center justify-end gap-1.5 whitespace-nowrap min-[1440px]:flex-nowrap">
                      <ActionButton
                        size="xsmall"
                        data-testid={`cluster-test-${c.id}`}
                        onClick={() => runTest(c.id)}
                        disabled={testing[c.id]}
                        loading={testing[c.id]}
                        title={tr('cluster.admin.test', 'Test')}
                      >
                        <Activity className="w-3.5 h-3.5" />
                        {tr('cluster.admin.test', 'Test')}
                      </ActionButton>
                      {checkOn && (
                        <ActionButton
                          size="xsmall"
                          data-testid={`check-cluster-${c.id}`}
                          onClick={() => setCheckTarget(c)}
                          title={tr('cluster.admin.check', 'Check')}
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          {tr('cluster.admin.check', 'Check')}
                        </ActionButton>
                      )}
                      {writes.access && (
                        <ActionButton
                          size="xsmall"
                          data-testid={`access-cluster-${c.id}`}
                          onClick={() => setAccessTarget(c)}
                          title={tr('cluster.admin.access', 'Manage access')}
                        >
                          <Users className="w-3.5 h-3.5" />
                          {tr('cluster.admin.access', 'Access')}
                        </ActionButton>
                      )}
                      {storesOn && (
                        <ActionButton
                          size="xsmall"
                          data-testid={`stores-cluster-${c.id}`}
                          onClick={() => setStoresTarget(c)}
                          title={tr('cluster.admin.stores', 'Stores')}
                        >
                          <Database className="w-3.5 h-3.5" />
                          {tr('cluster.admin.stores', 'Stores')}
                        </ActionButton>
                      )}
                      {writes.edit && (
                        <ActionButton
                          size="xsmall"
                          data-testid={`edit-cluster-${c.id}`}
                          onClick={() => setEditTarget(c)}
                          title={tr('cluster.admin.edit', 'Edit')}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          {tr('cluster.admin.edit', 'Edit')}
                        </ActionButton>
                      )}
                      {writes.remove && (
                        <ActionButton
                          size="xsmall"
                          variant="criticalWeak"
                          data-testid={`delete-cluster-${c.id}`}
                          onClick={() => { deleteMutation.reset(); setDeleteTarget(c) }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {tr('cluster.admin.delete', 'Delete')}
                        </ActionButton>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </TableBody>
          <TableFillerRows count={rowsPerPage - shown.rows.length} columnCount={CLUSTER_COLUMNS} />
        </Table>
        </div>
        <ListPager columnsId="admin/clusters" currentPage={shown.page} totalPages={shown.pages} total={found.length} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="clusters-pager" />
      </Card>

      {registerOpen && (
        <RegisterClusterDialog
          onClose={() => setRegisterOpen(false)}
          onRegistered={(name, clusterId) => {
            announceCreated(window.location.pathname, [{ kind: 'Cluster', name }])
            setRegisterOpen(false)
            refresh()
            // a cluster registered from the CLI tab opens its connection check, for whoever may run it
            if (clusterId && checkOn) setCheckAfter(clusterId)
          }}
        />
      )}

      {editTarget && (
        <EditClusterDialog
          cluster={editTarget}
          onClose={() => setEditTarget(null)}
          onReread={() => { setEditTarget(null); refresh() }}
          onSaved={(name, groups) => {
            announceDone(window.location.pathname, 'cluster.admin.saved', 'Saved {{name}}: {{what}}', { name, groups })
            setEditTarget(null)
            refresh()
          }}
        />
      )}

      {shownStores && storesOn && (
        <ClusterStores
          cluster={shownStores}
          onClose={() => {
            setStoresTarget(null)
            if (!fromMenu) return
            if (navigationType === 'PUSH') navigate(-1)
            else {
              const rest = new URLSearchParams(location.search)
              rest.delete('stores')
              navigate({ pathname: location.pathname, search: rest.size ? `?${rest}` : '' }, { replace: true })
            }
          }}
        />
      )}

      {checkTarget && checkOn && <ClusterCheck cluster={checkTarget} onClose={() => setCheckTarget(null)} />}

      {accessTarget && (
        <ClusterAccessModal cluster={accessTarget} onClose={() => setAccessTarget(null)} />
      )}

      {deleteTarget && (
        <Dialog
          alert
          size="sm"
          title={tr('cluster.delete.title', 'Delete cluster')}
          describedBy={questionId}
          onClose={() => setDeleteTarget(null)}
          busy={deleteMutation.isPending}
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setDeleteTarget(null)} disabled={deleteMutation.isPending} data-initial-focus="">
                {tr('common.cancel', 'Cancel')}
              </ActionButton>
              <ActionButton
                size="small"
                variant="criticalSolid"
                data-testid="delete-confirm"
                onClick={() => deleteMutation.mutate(deleteTarget.id)}
                disabled={deleteMutation.isPending}
                loading={deleteMutation.isPending}
              >
                {tr('cluster.delete.submit', 'Delete')}
              </ActionButton>
            </>
          }
        >
          <p id={questionId} className="text-sm text-fg-neutral">
            {tr('cluster.delete.confirm', 'Remove')} <span className="break-all font-semibold text-fg-neutral">{deleteTarget.display_name}</span>
            {deleteTarget.is_self_cluster
              ? ` — ${tr('cluster.delete.self', 'removed from the multi-cluster view only.')}`
              : ` — ${tr('cluster.delete.external', 'its stored kubeconfig is deleted too.')}`}
          </p>
          {deleteMutation.isError && (
            <p role="alert" data-testid="delete-cluster-error" className="mt-3 text-sm text-fg-critical break-words">
              {t('cluster.delete.failed', { defaultValue: 'Not deleted: {{reason}}', reason: failureText(deleteMutation.error) })}
            </p>
          )}
        </Dialog>
      )}
    </PageShell>
  )
}
