import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation, Trans } from 'react-i18next'
import { api, type WebhookConfigInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Loader2, ChevronDown, ChevronUp, Plus, RefreshCw, Search } from 'lucide-react'
import { applyWebhookConfigWatchEvent } from './webhooks/webhookConfigWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

type SortKey = null | 'name' | 'webhooksCount' | 'age'

function toRawJson(item: WebhookConfigInfo): Record<string, unknown> {
  return {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingWebhookConfiguration',
    metadata: {
      name: item.name,
      labels: item.labels || {},
      creationTimestamp: item.created_at,
    },
    webhooks: [],
  }
}

export default function ValidatingWebhookConfigurations() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: items, isLoading } = useQuery({
    queryKey: ['cluster', 'validatingwebhookconfigurations'],
    queryFn: rowsFirst(() => api.getValidatingWebhookConfigurations(false)),
  })
  const canCreate = useCanCreate('resource.validatingwebhookconfiguration.create', { group: 'admissionregistration.k8s.io', resource: 'validatingwebhookconfigurations' })

  useKubeWatchList({
    enabled: true,
    queryKey: ['cluster', 'validatingwebhookconfigurations'],
    path: '/apis/admissionregistration.k8s.io/v1/validatingwebhookconfigurations',
    query: 'watch=1',
    applyEvent: (prev, event) => applyWebhookConfigWatchEvent(prev as WebhookConfigInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filtered = useMemo(() => {
    if (!Array.isArray(items)) return [] as WebhookConfigInfo[]
    if (!searchQuery.trim()) return items
    const q = searchQuery.toLowerCase()
    return items.filter((item) => item.name.toLowerCase().includes(q))
  }, [items, searchQuery])

  const summary = useMemo(() => {
    const total = filtered.length
    let totalWebhooks = 0
    for (const item of filtered) {
      totalWebhooks += item.webhooks_count
    }
    return { total, totalWebhooks }
  }, [filtered])
  const cards = countsOf(items, summary)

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

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  const sorted = useMemo(() => {
    if (!sortKey) return filtered
    const list = [...filtered]

    const getValue = (item: WebhookConfigInfo): string | number => {
      switch (sortKey) {
        case 'name': return item.name
        case 'webhooksCount': return item.webhooks_count
        case 'age': return parseAgeSeconds(item.created_at)
        default: return ''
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
  }, [filtered, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sorted.length,
  })
  const totalPages = Math.max(1, Math.ceil(sorted.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  const paged = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sorted.slice(start, start + rowsPerPage)
  }, [sorted, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷 (cluster-scoped)
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(items)) return null
    const total = items.length
    return {
      source: 'base' as const,
      summary: `ValidatingWebhookConfiguration: ${total}`,
      data: {
        filters: { search: searchQuery || undefined },
        stats: { total },
        ...summarizeList(paged as unknown as Record<string, unknown>[], {
          total: sorted.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'webhooks_count'],
          linkBuilder: (w) => {
            const wh = w as unknown as WebhookConfigInfo
            return buildResourceLink('ValidatingWebhookConfiguration', undefined, wh.name)
          },
        }),
      },
    }
  }, [items, paged, sorted.length, currentPage, rowsPerPage, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['cluster', 'validatingwebhookconfigurations'], () => api.getValidatingWebhookConfigurations(true)))

  const createYamlTemplate = `apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata:
  name: sample-validating-webhook
webhooks:
  - name: sample.webhook.example.com
    admissionReviewVersions: ["v1"]
    sideEffects: None
    clientConfig:
      service:
        name: webhook-service
        namespace: default
        path: /validate
    rules:
      - operations: ["CREATE", "UPDATE"]
        apiGroups: [""]
        apiVersions: ["v1"]
        resources: ["pods"]
`

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('validatingWebhooks.title', 'ValidatingWebhookConfigurations')}</h1>
          <p className="mt-2 text-slate-400">
            {tr('validatingWebhooks.subtitle', 'Manage validating admission webhook configurations in the cluster.')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary max-w-full whitespace-normal flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('validatingWebhooks.create', 'Create ValidatingWebhookConfiguration')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('validatingWebhooks.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('validatingWebhooks.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <div className="shrink-0">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
          <input
            type="text"
            placeholder={tr('validatingWebhooks.searchPlaceholder', 'Search by name...')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-10 w-full pl-10 pr-4 bg-slate-700 border border-control rounded-lg text-sm text-ink placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary-500 focus:border-transparent"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-0 gap-y-1 rounded-lg border border-slate-700/70 bg-slate-800 shrink-0">
        <div className="px-4 py-2.5">
          <p className="text-xs leading-4 whitespace-nowrap text-slate-400">{tr('validatingWebhooks.stats.total', 'Total configurations')}</p>
          <p className="text-lg text-ink font-medium tabular-nums mt-1">{cards.total}</p>
        </div>
        <div className="px-4 py-2.5">
          <p className="text-xs leading-4 whitespace-nowrap text-slate-400">{tr('validatingWebhooks.stats.totalWebhooks', 'Total webhooks')}</p>
          <p className="text-lg text-ink font-medium tabular-nums mt-1">{cards.totalWebhooks}</p>
        </div>
      </div>

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('validatingWebhooks.matchCount', '{{count}} configuration{{suffix}} match.', {
            count: filtered.length,
            suffix: filtered.length === 1 ? '' : 's',
          })}
        </p>
      )}

      <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
        <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
          <table className="w-full text-sm min-w-[600px] table-fixed">
            <thead ref={theadRef} className="text-slate-400">
              <tr>
                <th className="text-left py-3 px-4 w-[400px] cursor-pointer" {...sortHead('name')}>
                  <SortButton>
                    {tr('validatingWebhooks.table.name', 'Name')}{renderSortIcon('name')}
                  </SortButton>
                </th>
                <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('webhooksCount')}>
                  <SortButton>
                    {tr('validatingWebhooks.table.webhooks', 'Webhooks')}{renderSortIcon('webhooksCount')}
                  </SortButton>
                </th>
                <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                  <SortButton>
                    {tr('validatingWebhooks.table.age', 'Age')}{renderSortIcon('age')}
                  </SortButton>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700">
              {paged.map((item, idx) => (
                <tr
                      ref={idx === 0 ? firstRowRef : undefined}
                  key={item.name}
                  className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                  {...openOnPress(() => openDetail({
                    kind: 'ValidatingWebhookConfiguration',
                    name: item.name,
                    rawJson: toRawJson(item),
                  }))}
                >
                  <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{item.name}</span></td>
                  <td className="py-3 px-4 text-xs font-mono">{item.webhooks_count}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={3} className="py-10 px-4 text-center text-slate-400">
                    <div className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      
                      <Trans i18nKey="common.loading" />
                    </div>
                  </td>
                </tr>
              )}

              {sorted.length === 0 && !isLoading && (
                <TableEmptyRow colSpan={3} resource="validatingwebhookconfigurations" searching={!!searchQuery.trim()} />
              )}
            </tbody>
              <AdaptiveTableFillerRows count={rowsPerPage - paged.length} columnCount={3} />
          </table>
        </div>
        <ListPager columnsId="cluster/validating-webhooks" currentPage={currentPage} totalPages={totalPages} total={sorted.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
      </div>

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('validatingWebhooks.createTitle', 'Create ValidatingWebhookConfiguration from YAML')}
          initialYaml={createYamlTemplate}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['cluster', 'validatingwebhookconfigurations'] })
          }}
        />
      )}
    </div>
  )
}
