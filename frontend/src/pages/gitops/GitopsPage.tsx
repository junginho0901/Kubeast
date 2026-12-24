import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ExternalLink, GitBranch, Loader2, RefreshCw, Search, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'

import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { RefreshFailure } from '@/components/RefreshFailure'
import { StatusFacets } from '@/components/StatusFacets'
import { openOnPress } from '@/components/openOnPress'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useCluster } from '@/contexts/ClusterContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { useAIContext } from '@/hooks/useAIContext'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { failureOf, refreshList, useRefresh } from '@/hooks/useRefresh'
import { api, type GitopsItem, type GitopsList } from '@/services/api'
import { useWatchChanges } from '@/services/useWatchChanges'
import { failureText } from '@/utils/failureText'
import { classifyReadFailure } from '@/utils/aiContext/readFailure'
import { formatAge } from '@/utils/time'

import {
  chatLayer,
  destinationText,
  facetOptions,
  facetSpecs,
  filtered,
  inProblemOrder,
  kindProblems,
  noneInstalled,
  nothingRead,
  readyText,
  replicasText,
  argoLink,
  sourceText,
  stageOf,
  type Filters,
} from './gitopsRows'
import { gitopsToolOf } from './gitopsTools'

// A list follows the cluster by a watch only up to this many objects: an Argo CD Application writes its status again
// every few minutes, so a long list would be read again all the time. Past it only Refresh reads, and the screen says so.
const LIVE_MAX = 300

type Tr = (key: string, fallback: string) => string
type Col = { key: string; label: string; defaultLabel: string; cell: (i: GitopsItem, tr: Tr) => string }

const COLUMNS: Record<string, Col[]> = {
  argocd: [
    { key: 'project', label: 'gitopsPage.col.project', defaultLabel: 'Project', cell: (i) => i.project ?? '' },
    { key: 'sync', label: 'gitopsPage.col.sync', defaultLabel: 'Sync', cell: (i) => i.sync?.status ?? '' },
    { key: 'health', label: 'gitopsPage.col.health', defaultLabel: 'Health', cell: (i) => i.health?.status ?? '' },
    { key: 'revision', label: 'gitopsPage.col.revision', defaultLabel: 'Revision', cell: (i) => i.sync?.revision ?? '' },
    { key: 'operation', label: 'gitopsPage.col.operation', defaultLabel: 'Last operation', cell: (i) => i.operation?.phase ?? '' },
    { key: 'source', label: 'gitopsPage.col.source', defaultLabel: 'Source', cell: (i) => sourceText(i) },
    { key: 'destination', label: 'gitopsPage.col.destination', defaultLabel: 'Destination', cell: (i) => destinationText(i) },
  ],
  flux: [
    { key: 'kind', label: 'gitopsPage.col.kind', defaultLabel: 'Kind', cell: (i) => i.kind ?? '' },
    { key: 'ready', label: 'gitopsPage.col.ready', defaultLabel: 'Ready', cell: (i) => readyText(i) },
    { key: 'reason', label: 'gitopsPage.col.reason', defaultLabel: 'Reason', cell: (i) => (typeof i.ready === 'object' ? (i.ready?.reason ?? '') : '') },
    { key: 'revision', label: 'gitopsPage.col.revision', defaultLabel: 'Revision', cell: (i) => i.revision ?? '' },
    { key: 'source', label: 'gitopsPage.col.source', defaultLabel: 'Source', cell: (i) => sourceText(i) },
    { key: 'suspended', label: 'gitopsPage.col.suspended', defaultLabel: 'Suspended', cell: (i, tr) => (i.suspended ? tr('common.yes', 'Yes') : tr('common.no', 'No')) },
  ],
  rollouts: [
    { key: 'strategy', label: 'gitopsPage.col.strategy', defaultLabel: 'Strategy', cell: (i) => i.strategy ?? '' },
    { key: 'phase', label: 'gitopsPage.col.phase', defaultLabel: 'Phase', cell: (i) => i.phase ?? '' },
    { key: 'step', label: 'gitopsPage.col.step', defaultLabel: 'Step', cell: (i) => i.step ?? '' },
    { key: 'weight', label: 'gitopsPage.col.weight', defaultLabel: 'Weight', cell: (i) => (i.weight === undefined ? '' : `${i.weight}%`) },
    { key: 'replicas', label: 'gitopsPage.col.replicas', defaultLabel: 'Ready/Desired', cell: (i) => replicasText(i) },
    { key: 'image', label: 'gitopsPage.col.image', defaultLabel: 'Image', cell: (i) => i.image ?? '' },
  ],
}

const STAGE_TEXT: Record<string, string> = { critical: 'text-red-400', warning: 'text-yellow-400', unknown: 'text-slate-400', ok: '' }

// Argo CD's Sync and Health read as state badges, as on the application's own screen
const STAGE_BADGE: Record<string, string> = { critical: 'badge-error', warning: 'badge-warning', unknown: 'badge-neutral', ok: 'badge-success' }

function badgeOf(col: string, i: GitopsItem): string | null {
  if (col === 'sync') return STAGE_BADGE[i.sync_stage ?? 'unknown']
  if (col === 'health') return STAGE_BADGE[i.health_stage ?? 'unknown']
  return null
}

function stageClass(col: string, i: GitopsItem): string {
  switch (col) {
    case 'sync': return STAGE_TEXT[i.sync_stage ?? 'unknown']
    case 'health': return STAGE_TEXT[i.health_stage ?? 'unknown']
    case 'operation': return STAGE_TEXT[i.operation?.stage ?? 'ok']
    case 'ready':
    case 'phase': return STAGE_TEXT[stageOf(i)]
    default: return ''
  }
}

// One page for the three GitOps screens (gitopsTools.ts): a list of what Argo CD, Flux or Argo Rollouts manage, read-only.
// Fixing is done in Git, so there is no Sync, Promote or Abort here.
export default function GitopsPage() {
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...options }) as string, [t])
  const { pathname } = useLocation()
  const { currentCluster: cluster } = useCluster()
  const queryClient = useQueryClient()
  const { open: openDetail } = useResourceDetail()
  const tool = gitopsToolOf(pathname)
  const argoCfg = useClusterFeatures().data?.gitops?.argocd
  const title = t(tool.title, { defaultValue: tool.defaultTitle })
  const specs = useMemo(() => facetSpecs(tool.id), [tool.id])
  const columns = COLUMNS[tool.id]

  const [filters, setFilters] = useState<Filters>({ search: '', chosen: {} })
  const [page, setPage] = useState(1)
  useEffect(() => {
    setFilters({ search: '', chosen: {} })
    setPage(1)
  }, [tool.id, cluster])

  const queryKey = useMemo(() => ['gitops', tool.id, cluster], [tool.id, cluster])
  const query = useQuery({ queryKey, queryFn: () => api.getGitopsList(tool.id), retry: false })
  const list: GitopsList | undefined = query.data
  const readFailure = query.isError ? classifyReadFailure(query.error) : undefined
  // a read again that failed keeps the rows and says so; one that was never answered has no rows to keep
  const refetchFailure = query.isError && list ? failureOf(query.error, query.errorUpdatedAt) : null
  const refused = readFailure?.refused && !list ? readFailure.reason : undefined

  const live = !!list && list.total <= LIVE_MAX && !list.truncated
  useWatchChanges({
    enabled: live,
    paths: (list?.kinds ?? []).filter((k) => k.served && !k.forbidden && k.group !== undefined && k.version && k.plural).map((k) => `/apis/${k.group}/${k.version}/${k.plural}`),
    read: [queryKey],
    clusterWide: false,
  })

  const { refresh, refreshing, failure: refreshFailure } = useRefresh(() => refreshList(queryClient, queryKey, () => api.getGitopsList(tool.id)))

  const items = list?.items
  const visible = useMemo(() => inProblemOrder(filtered(items ?? [], specs, filters)), [items, specs, filters])
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: visible.length })
  const totalPages = Math.max(1, Math.ceil(visible.length / rowsPerPage))
  useEffect(() => { if (page > totalPages) setPage(totalPages) }, [page, totalPages])
  const paged = visible.slice((page - 1) * rowsPerPage, page * rowsPerPage)

  const problems = list ? kindProblems(list.kinds) : undefined
  const absent = !!list && noneInstalled(list.kinds)
  const unread = !!list && nothingRead(list.kinds)

  const layer = chatLayer({
    tool: tool.id,
    cluster,
    list,
    filters,
    read: {
      loading: query.isLoading,
      refused,
      failed: readFailure && !readFailure.refused && !list ? { status: readFailure.status, reason: readFailure.reason } : undefined,
    },
  })
  useAIContext({ source: 'base', summary: layer.summary, data: layer.data }, [layer.summary, JSON.stringify(layer.data)])

  const openRow = (i: GitopsItem) =>
    openDetail({
      kind: 'CustomResourceInstance',
      name: i.name,
      namespace: i.namespace || undefined,
      rawJson: { kind: i.kind, group: i.group, version: i.version, crd_name: `${i.plural}.${i.group}`, scope: i.namespace ? 'Namespaced' : 'Cluster' },
    })

  const colCount = 3 + columns.length
  const noticeLines: { icon: 'shield' | 'warn'; text: string; testId: string }[] = []
  if (problems && !unread) {
    if (problems.forbidden.length) noticeLines.push({ icon: 'shield', testId: 'gitops-forbidden', text: tr('common.forbiddenEmpty', 'You do not have permission to view {{resource}} in this cluster.', { resource: problems.forbidden.join(', ') }) })
    for (const f of problems.forbiddenIn) noticeLines.push({ icon: 'shield', testId: 'gitops-forbidden-in', text: tr('gitopsPage.forbiddenIn', 'Not read in {{namespaces}}: you do not have permission to view {{resource}} there.', { namespaces: f.namespaces.join(', '), resource: f.kind }) })
    for (const f of problems.failed) noticeLines.push({ icon: 'warn', testId: 'gitops-failed', text: tr('gitopsPage.kindFailed', 'Could not read {{resource}}: {{reason}}', { resource: f.kind, reason: f.reason }) })
    if (problems.notRead.length) noticeLines.push({ icon: 'warn', testId: 'gitops-kinds-not-read', text: tr('gitopsPage.kindsNotRead', 'Not read, the list was already cut: {{resource}}. Their objects are not counted as none.', { resource: problems.notRead.join(', ') }) })
  }
  if (list?.read_namespaces?.length && !absent) noticeLines.push({ icon: 'shield', testId: 'gitops-read-namespaces', text: tr('gitopsPage.readNamespaces', 'Read only in the namespaces you may use: {{namespaces}}. Objects elsewhere, such as an Argo CD namespace outside them, are not listed.', { namespaces: list.read_namespaces.join(', ') }) })
  const filtering = !!filters.search || Object.values(filters.chosen).some(Boolean)

  return (
    <div className="flex h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] flex-col gap-4" data-testid="gitops-page">
      <div className="page-head shrink-0 items-center">
        <h1 className="flex items-center gap-3 text-3xl font-semibold text-ink">
          <GitBranch aria-hidden className="h-7 w-7 text-slate-400" />
          {title}
        </h1>
        <button type="button" onClick={refresh} disabled={refreshing} className="btn btn-secondary flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          {tr('gitopsPage.refresh', 'Refresh')}
        </button>
      </div>

      <RefreshFailure failure={refreshFailure ?? refetchFailure} />

      <div className="relative min-w-[min(100%,18rem)] shrink-0">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={filters.search}
          onChange={(e) => { setFilters({ ...filters, search: e.target.value }); setPage(1) }}
          placeholder={tr('gitopsPage.search', 'Search by name, namespace or project...')}
          className="field w-full pl-10 pr-4"
        />
      </div>

      {list && !absent && !unread && (
        <div className="flex shrink-0 flex-wrap gap-x-6 gap-y-2">
          {specs.map((spec) => (
            <StatusFacets
              key={spec.id}
              id={spec.id}
              label={tr(`gitopsPage.facet.${spec.id}`, spec.label)}
              facets={facetOptions(list.items, specs, spec, filters)}
              chosen={filters.chosen[spec.id]}
              onChoose={(value) => { setFilters({ ...filters, chosen: { ...filters.chosen, [spec.id]: value } }); setPage(1) }}
            />
          ))}
        </div>
      )}

      {noticeLines.length > 0 && (
        <div role="status" data-testid="gitops-notice" className="callout callout-warning block shrink-0 space-y-1 px-4 py-3">
          {noticeLines.map((line) => (
            <p key={line.text} data-testid={line.testId} className="flex items-start gap-3">
              {line.icon === 'shield' ? <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />}
              <span className="min-w-0 break-words">{line.text}</span>
            </p>
          ))}
        </div>
      )}

      {list?.truncated && (
        <p data-testid="gitops-truncated" className="shrink-0 text-sm text-slate-400">
          {tr('gitopsPage.truncated', 'Only the first {{count}} objects are listed.', { count: list.total })}
        </p>
      )}
      {list && !live && !absent && !unread && (
        <p data-testid="gitops-not-live" className="shrink-0 text-sm text-slate-400">
          {tr('gitopsPage.notLive', 'This list does not update by itself past {{max}} objects. Use Refresh.', { max: LIVE_MAX })}
        </p>
      )}

      <div ref={containerRef} className="card flex min-h-0 flex-1 flex-col">
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-x-auto">
          <table className="w-full min-w-[900px] table-fixed text-sm">
            <thead ref={theadRef} className="text-slate-400">
              <tr>
                <th data-col="namespace" className="col-low w-[160px] px-4 py-3 text-left">{tr('gitopsPage.col.namespace', 'Namespace')}</th>
                <th data-col="name" className="px-4 py-3 text-left">{tr('gitopsPage.col.name', 'Name')}</th>
                {columns.map((c) => (
                  <th key={c.key} data-col={c.key} className="px-4 py-3 text-left">{tr(c.label, c.defaultLabel)}</th>
                ))}
                <th data-col="age" className="col-low w-[100px] px-4 py-3 text-left">{tr('gitopsPage.col.age', 'Age')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700">
              {paged.map((i, idx) => (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={`${i.plural}.${i.group}/${i.namespace || '-'}/${i.name}`}
                  data-stage={stageOf(i)}
                  className="cursor-pointer text-slate-200 hover:bg-slate-800/60"
                  {...openOnPress(() => openRow(i))}
                >
                  <td className="col-low px-4 py-3 font-mono text-xs" title={i.namespace}>{i.namespace || '-'}</td>
                  <td className="px-4 py-3 font-medium text-ink">
                    <span className="flex items-center gap-2">
                      <span className="block truncate" title={i.name}>{i.name}</span>
                      {tool.id === 'argocd' && argoLink(argoCfg, i) && (
                        <a
                          href={argoLink(argoCfg, i)!}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="gitops-argo-link"
                          aria-label={tr('gitopsPage.openInArgo', 'Open {{name}} in Argo CD', { name: i.name })}
                          onClick={(e) => e.stopPropagation()}
                          className="-m-[4px] inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-sm text-slate-400 hover:text-ink"
                        >
                          <ExternalLink aria-hidden className="h-4 w-4" />
                        </a>
                      )}
                    </span>
                  </td>
                  {columns.map((c) => {
                    const text = c.cell(i, tr)
                    const badge = text ? badgeOf(c.key, i) : null
                    return <td key={c.key} className={`px-4 py-3 font-mono text-xs ${stageClass(c.key, i)}`}><span className={badge ? `badge ${badge}` : 'block truncate'} title={text}>{text}</span></td>
                  })}
                  <td className="col-low px-4 py-3 font-mono text-xs">{i.created_at ? formatAge(i.created_at) : ''}</td>
                </tr>
              ))}
              {query.isLoading && (
                <tr>
                  <td colSpan={colCount} className="px-4 py-10 text-center text-slate-400">
                    <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />{tr('common.loading', 'Loading...')}</span>
                  </td>
                </tr>
              )}
              {!query.isLoading && refused && (
                <tr><td colSpan={colCount} data-testid="gitops-refused" className="px-4 py-6 text-center text-notice-text-empty">{tr('gitopsPage.refused', 'You do not have permission to view this list: {{reason}}', { reason: refused })}</td></tr>
              )}
              {!query.isLoading && readFailure && !readFailure.refused && !list && (
                <tr><td colSpan={colCount} data-testid="gitops-failed-read" className="px-4 py-6 text-center text-notice-text-empty">{tr('gitopsPage.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(query.error) })}</td></tr>
              )}
              {absent && (
                <tr><td colSpan={colCount} data-testid="gitops-not-installed" className="px-4 py-6 text-center text-notice-text-empty">{tr('common.notInstalledEmpty', '{{resource}} is not installed on this cluster (no CustomResourceDefinition).', { resource: String(title) })}</td></tr>
              )}
              {unread && (
                <tr>
                  <td colSpan={colCount} data-testid="gitops-not-read" className="px-4 py-6 text-center text-notice-text-empty">
                    {list!.kinds.filter((k) => k.served).map((k) => (
                      <span key={k.crd} className="block">
                        {k.forbidden
                          ? tr('common.forbiddenEmpty', 'You do not have permission to view {{resource}} in this cluster.', { resource: k.kind })
                          : tr('gitopsPage.kindFailed', 'Could not read {{resource}}: {{reason}}', { resource: k.kind, reason: k.error ?? '' })}
                      </span>
                    ))}
                  </td>
                </tr>
              )}
              {list && !absent && !unread && visible.length === 0 && (
                <tr><td colSpan={colCount} data-testid="gitops-empty" className="px-4 py-6 text-center text-notice-text-empty">{filtering ? tr('common.noSearchResults', 'No results found.') : tr('common.listEmpty', 'No items.')}</td></tr>
              )}
            </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - paged.length} columnCount={colCount} />
          </table>
        </div>
        <ListPager columnsId={`gitops/${tool.id}`} currentPage={page} totalPages={totalPages} total={visible.length} rowsPerPage={rowsPerPage} onPageChange={setPage} />
      </div>
    </div>
  )
}
