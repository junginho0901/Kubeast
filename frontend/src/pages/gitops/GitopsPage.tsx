import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ExternalLink, GitBranch, RefreshCw, ShieldAlert } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'

import { RefreshFailure } from '@/components/RefreshFailure'
import { StatusFacets } from '@/components/StatusFacets'
import { openOnPress } from '@/components/openOnPress'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { ListPager } from '@/components/ui/TablePagination'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { TableEmptyRow } from '@/components/TableEmptyRow'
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

const STAGE_TEXT: Record<string, string> = { critical: 'text-fg-critical', warning: 'text-fg-warning', unknown: 'text-fg-neutral-muted', ok: '' }

// Argo CD's Sync and Health read as state badges, as on the application's own screen
const STAGE_BADGE: Record<string, Tone> = { critical: 'critical', warning: 'warning', unknown: 'neutral', ok: 'positive' }

function badgeOf(col: string, i: GitopsItem): Tone | null {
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
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]" data-testid="gitops-page">
      <PageHead
        className="shrink-0 items-center"
        title={
          <span className="flex items-center gap-3">
            <GitBranch aria-hidden className="h-7 w-7 text-fg-neutral-muted" />
            {title}
          </span>
        }
        actions={
          <ActionButton onClick={refresh} loading={refreshing} disabled={refreshing} prefixIcon={<RefreshCw className="h-4 w-4" />}>
            {tr('gitopsPage.refresh', 'Refresh')}
          </ActionButton>
        }
      />

      <RefreshFailure failure={refreshFailure ?? refetchFailure} />

      <SearchInput
        size="small"
        className="min-w-[min(100%,18rem)] shrink-0"
        value={filters.search}
        onValueChange={(search) => { setFilters({ ...filters, search }); setPage(1) }}
        placeholder={tr('gitopsPage.search', 'Search by name, namespace or project…')}
        aria-label={tr('gitopsPage.search', 'Search by name, namespace or project…')}
      />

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
        <Callout tone="warning" role="status" data-testid="gitops-notice" className="shrink-0 space-y-1">
          {noticeLines.map((line) => (
            <p key={line.text} data-testid={line.testId} className="flex items-start gap-3">
              {line.icon === 'shield' ? <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-fg-warning-contrast" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-fg-warning-contrast" />}
              <span className="min-w-0 break-words">{line.text}</span>
            </p>
          ))}
        </Callout>
      )}

      {list?.truncated && (
        <p data-testid="gitops-truncated" className="shrink-0 text-sm text-fg-neutral-muted">
          {tr('gitopsPage.truncated', 'Only the first {{count}} objects are listed.', { count: list.total })}
        </p>
      )}
      {list && !live && !absent && !unread && (
        <p data-testid="gitops-not-live" className="shrink-0 text-sm text-fg-neutral-muted">
          {tr('gitopsPage.notLive', 'This list does not update by itself past {{max}} objects. Use Refresh.', { max: LIVE_MAX })}
        </p>
      )}

      <Card ref={containerRef} fill>
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-x-auto">
          <Table fixed minWidth={900}>
            <TableHead ref={theadRef}>
              <tr>
                <Th data-col="namespace" low width={160}>{tr('gitopsPage.col.namespace', 'Namespace')}</Th>
                <Th data-col="name">{tr('gitopsPage.col.name', 'Name')}</Th>
                {columns.map((c) => (
                  <Th key={c.key} data-col={c.key}>{tr(c.label, c.defaultLabel)}</Th>
                ))}
                <Th data-col="age" low width={100}>{tr('gitopsPage.col.age', 'Age')}</Th>
              </tr>
            </TableHead>
            <TableBody>
              {paged.map((i, idx) => (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={`${i.plural}.${i.group}/${i.namespace || '-'}/${i.name}`}
                  data-stage={stageOf(i)}
                  className="cursor-pointer text-fg-neutral hover:bg-bg-layer-default/60"
                  {...openOnPress(() => openRow(i))}
                >
                  <td className="col-low px-4 py-3 font-mono text-xs" title={i.namespace}>{i.namespace || '-'}</td>
                  <td className="px-4 py-3 font-medium text-fg-neutral">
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
                          className="-m-[4px] inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-sm text-fg-neutral-muted hover:text-fg-neutral"
                        >
                          <ExternalLink aria-hidden className="h-4 w-4" />
                        </a>
                      )}
                    </span>
                  </td>
                  {columns.map((c) => {
                    const text = c.cell(i, tr)
                    const badge = text ? badgeOf(c.key, i) : null
                    return <td key={c.key} className={`px-4 py-3 font-mono text-xs ${stageClass(c.key, i)}`}>{badge ? <Badge tone={badge} title={text}>{text}</Badge> : <span className="block truncate" title={text}>{text}</span>}</td>
                  })}
                  <td className="col-low px-4 py-3 font-mono text-xs">{i.created_at ? formatAge(i.created_at) : ''}</td>
                </tr>
              ))}
              {query.isLoading && <TableSkeletonRows columns={colCount} label={tr('common.loading', 'Loading…')} />}
              {!query.isLoading && refused && (
                <TableEmptyRow colSpan={colCount} testId="gitops-refused">{tr('gitopsPage.refused', 'You do not have permission to view this list: {{reason}}', { reason: refused })}</TableEmptyRow>
              )}
              {!query.isLoading && readFailure && !readFailure.refused && !list && (
                <TableEmptyRow colSpan={colCount} testId="gitops-failed-read">{tr('gitopsPage.readFailed', 'Could not read the list: {{reason}}', { reason: failureText(query.error) })}</TableEmptyRow>
              )}
              {absent && (
                <TableEmptyRow colSpan={colCount} testId="gitops-not-installed">{tr('common.notInstalledEmpty', '{{resource}} is not installed on this cluster (no CustomResourceDefinition).', { resource: String(title) })}</TableEmptyRow>
              )}
              {unread && (
                <TableEmptyRow colSpan={colCount} testId="gitops-not-read">
                  {list!.kinds.filter((k) => k.served).map((k) => (
                      <span key={k.crd} className="block">
                        {k.forbidden
                          ? tr('common.forbiddenEmpty', 'You do not have permission to view {{resource}} in this cluster.', { resource: k.kind })
                          : tr('gitopsPage.kindFailed', 'Could not read {{resource}}: {{reason}}', { resource: k.kind, reason: k.error ?? '' })}
                      </span>
                    ))}
                </TableEmptyRow>
              )}
              {list && !absent && !unread && visible.length === 0 && (
                <TableEmptyRow colSpan={colCount} testId="gitops-empty">{filtering ? tr('common.noSearchResults', 'No results found.') : tr('common.listEmpty', 'No items.')}</TableEmptyRow>
              )}
            </TableBody>
            <TableFillerRows count={rowsPerPage - paged.length} columnCount={colCount} />
          </Table>
        </div>
        <ListPager columnsId={`gitops/${tool.id}`} currentPage={page} totalPages={totalPages} total={visible.length} rowsPerPage={rowsPerPage} onPageChange={setPage} />
      </Card>
    </PageShell>
  )
}
