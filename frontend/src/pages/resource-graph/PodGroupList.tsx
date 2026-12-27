import type { Tone } from '@/components/ui/badgeTone'
// The window a group box opens: every pod of the group's owner — the ones drawn apart too — from the Pods
// page's server page (owner, card colour, search, problems first), or the members of a PVC or PV group.

import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { SearchInput } from '@/components/ui/SearchInput'
import { Table, TableBody, TableHead, Th } from '@/components/ui/Table'
import type { ResourceGraphNode } from '@/services/api'
import { readPodPageSince } from '@/services/podPageRead'
import { ListPager } from '@/components/ui/TablePagination'
import { Dialog } from '@/components/ui/Dialog'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { useAIContext } from '@/hooks/useAIContext'
import { buildResourceLink } from '@/utils/resourceLink'
import { formatAge, utcTitle } from '@/utils/time'
import { getStatusColor } from '../workloads/pods/podHelpers'
import { kindIcon } from './constants'
import { unlessRefused } from '@/services/queryDefaults'
import { openOnPress } from '@/components/openOnPress'

const TONE_DOT: Record<Tone, string> = {
  neutral: 'bg-bg-neutral-solid-muted',
  brand: 'bg-bg-brand-solid',
  informative: 'bg-bg-informative-solid',
  positive: 'bg-bg-positive-solid',
  warning: 'bg-mark-warning',
  critical: 'bg-bg-critical-solid',
}

const ROWS = 20

type Health = 'ok' | 'warn' | 'error'

interface Props {
  group: ResourceGraphNode
  onClose: () => void
  onExpand: (id: string) => void
  onOpen: (target: { kind: string; name: string; namespace?: string }) => void
}

export function PodGroupList({ group, onClose, onExpand, onOpen }: Props) {
  const { t } = useTranslation()
  const [health, setHealth] = useState<Health | undefined>()
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const isPods = group.kind === 'Pod'

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 250)
    return () => clearTimeout(id)
  }, [search])
  useEffect(() => setPage(1), [q, health])

  const owner = `${group.ownerKind ?? ''}/${group.ownerName ?? ''}`
  const queryClient = useQueryClient()
  const podGroupKey = ['resource-graph-group', group.namespace, owner, health, q, page]
  const podPage = useQuery({
    queryKey: podGroupKey,
    queryFn: () => readPodPageSince(queryClient, podGroupKey, {
      namespace: group.namespace, owner, health, q: q || undefined, sort: 'health', offset: (page - 1) * ROWS, limit: ROWS,
    }),
    enabled: isPods,
    // listed rows (no revision) cost the cluster a list: ask less often
    refetchInterval: (query) => unlessRefused(query.state.error, query.state.data && !query.state.data.revision ? 30000 : 5000),
  })

  // a PVC or PV group: its members, searched here
  const members = useMemo(() => {
    const all = group.members ?? []
    return q ? all.filter((m) => m.toLowerCase().includes(q.toLowerCase())) : all
  }, [group.members, q])

  const stats = podPage.data?.stats
  const total = isPods ? (podPage.data?.total ?? 0) : members.length
  const totalPages = Math.max(1, Math.ceil(total / ROWS))
  const rows = isPods ? podPage.data?.items ?? [] : []
  const memberRows = isPods ? [] : members.slice((page - 1) * ROWS, page * ROWS)

  useAIContext(isPods ? (podPage.data ? {
    source: 'PodGroupList', part: true,
    summary: `${group.ownerKind} ${group.ownerName} Pod list — Pod: ${stats?.total ?? 0} (graph group: ${group.count})${health ? ` · ${health}` : ''}${q ? ` · search "${q}"` : ''}`,
    data: {
      stats: stats ? { total: stats.total, health: stats.health, top_reasons: stats.top_reasons } : undefined,
      visible_items: rows.map((p) => ({
        kind: 'Pod', name: p.name, namespace: p.namespace, status: p.status, restarts: p.restart_count, node: p.node_name,
        _link: buildResourceLink('Pod', p.namespace, p.name),
      })),
    },
  } : null) : {
    source: 'PodGroupList', part: true,
    summary: `${group.kind} group ${group.name} — count: ${group.count}`,
    data: { visible_items: memberRows.map((name) => ({ kind: group.kind, name, namespace: group.namespace || undefined })) },
  }, [isPods, podPage.data, stats, rows, group, health, q, memberRows])

  const chips: [Health | undefined, string, number | undefined, ('positive' | 'warning' | 'critical')?][] = [
    [undefined, t('resourceGraph.group.all', 'All'), stats?.total],
    ['ok', t('resourceGraph.group.ok', 'Healthy'), stats?.health?.ok, 'positive'],
    ['warn', t('resourceGraph.group.warn', 'Warning'), stats?.health?.warn, 'warning'],
    ['error', t('resourceGraph.group.error', 'Error'), stats?.health?.error, 'critical'],
  ]

  return (
    <Dialog
      size="lg"
      fill={80}
      label={t('resourceGraph.group.title', { defaultValue: '{{kind}} group', kind: group.kind })}
      footer={null}
      onClose={onClose}
      testId="pod-group-list"
      title={isPods ? group.ownerName : group.name}
      subtitle={<>
        <span className="block text-xs">{isPods ? `${group.ownerKind} · ${group.namespace}` : t('resourceGraph.group.title', { defaultValue: '{{kind}} group', kind: group.kind })}</span>
        <span className="block text-sm">{t('resourceGraph.group.inGraph', { defaultValue: '{{count}} in this box of the graph', count: group.count })}</span>
      </>}
      icon={<span className="text-xl">{kindIcon[group.kind] || '📄'}</span>}
    >
      <div className="-mx-6 -mb-6 flex min-h-0 flex-1 flex-col">
        <div className="px-6 pb-5 border-b border-stroke-neutral-muted space-y-4 shrink-0">
          {isPods && (
            <ChipGroup data-testid="pod-group-chips">
              {chips.map(([value, label, count, tone]) => (
                <Chip key={label} selected={health === value} onClick={() => setHealth(value)} data-health={value ?? 'all'} count={count ?? '-'}>
                  {tone && <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT[tone]}`} />}
                  {label}
                </Chip>
              ))}
            </ChipGroup>
          )}
          <SearchInput
            value={search}
            onValueChange={setSearch}
            placeholder={isPods ? t('resourceGraph.group.searchPods', 'Search name, node or IP') : t('resourceGraph.group.searchMembers', 'Search name')}
            aria-label={t('resourceGraph.group.search', 'Search this group')}
            className="w-full"
          />
        </div>

        <div className="flex-1 min-h-0 overflow-auto">
          <Table>
            <TableHead sticky className="text-xs">
              <tr className="border-b border-stroke-neutral-subtle">
                <Th>{t('pods.table.name', 'Name')}</Th>
                {isPods && (
                  <>
                    <Th>{t('pods.table.status', 'Status')}</Th>
                    <Th>{t('pods.table.restarts', 'Restarts')}</Th>
                    <Th>{t('pods.table.node', 'Node')}</Th>
                    <Th className="whitespace-nowrap">{t('pods.table.age', 'Age')}</Th>
                  </>
                )}
              </tr>
            </TableHead>
            <TableBody divided={false}>
              {isPods ? rows.map((p) => (
                <tr
                  key={`${p.namespace}/${p.name}`}
                  className="border-b border-stroke-neutral-subtle/60 hover:bg-bg-neutral-weak/40 cursor-pointer"
                  {...openOnPress(() => onOpen({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                  data-testid="pod-group-row"
                >
                  <td className="py-2 px-4 font-mono text-xs text-fg-neutral">{p.name}</td>
                  <td className="py-2 px-4"><Badge tone={(p.status ?? '').includes('StatusUnknown') ? 'critical' : getStatusColor(p.status || '-')}>{p.status || '-'}</Badge></td>
                  <td className="py-2 px-4 font-mono text-xs text-fg-neutral">{p.restart_count}</td>
                  <td className="py-2 px-4 font-mono text-xs text-fg-neutral">{p.node_name || '-'}</td>
                  <td className="py-2 px-4 text-xs text-fg-neutral" title={utcTitle(p.created_at)}>{p.created_at ? formatAge(p.created_at) : '-'}</td>
                </tr>
              )) : memberRows.map((name) => (
                <tr
                  key={name}
                  className="border-b border-stroke-neutral-subtle/60 hover:bg-bg-neutral-weak/40 cursor-pointer"
                  {...openOnPress(() => onOpen({ kind: group.kind, name, namespace: group.namespace || undefined }))}
                  data-testid="pod-group-row"
                >
                  <td className="py-2 px-4 font-mono text-xs text-fg-neutral">{name}</td>
                </tr>
              ))}
              {(isPods ? rows.length === 0 && !podPage.isLoading : memberRows.length === 0) && (
                <TableEmptyRow colSpan={isPods ? 5 : 1} resource={isPods ? 'pods' : group.kind === 'PersistentVolume' ? 'persistentvolumes' : 'persistentvolumeclaims'} searching={!!q || !!health} />
              )}
            </TableBody>
          </Table>
        </div>

        <ListPager currentPage={page} totalPages={totalPages} total={total} counted={!isPods || !!podPage.data || !podPage.isError} rowsPerPage={ROWS} onPageChange={setPage} showPageSize={false} testId="pod-group-pager" />
        <div className="flex flex-wrap justify-end gap-2 px-4 py-3 border-t border-stroke-neutral-muted shrink-0">
          {isPods && (
            <ActionButton variant="brandSolid" size="small" onClick={() => onExpand(group.id)} data-testid="pod-group-expand">
              {t('resourceGraph.group.expand', 'Expand this group in the graph')}
            </ActionButton>
          )}
        </div>
      </div>
    </Dialog>
  )
}
