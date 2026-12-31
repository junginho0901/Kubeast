import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type WebhookConfigInfo } from '@/services/api'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { rowsFirst } from '@/services/firstRows'
import { ListFilterRow } from '@/components/ListFilterRow'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import ResourceYamlCreateDialog from '@/components/ResourceYamlCreateDialog'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { ageSeconds as parseAgeSeconds, formatAge } from '@/utils/time'
import { ListPager } from '@/components/ui/TablePagination'
import { useAIContext } from '@/hooks/useAIContext'
import { useCanCreate } from '@/hooks/useCanCreate'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { Plus, RefreshCw } from '@/components/ui/icons'
import { applyWebhookConfigWatchEvent } from './webhooks/webhookConfigWatchNormalize'
import { countsOf } from '@/utils/listCounts'
import { openOnPress } from '@/components/openOnPress'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { SearchInput } from '@/components/ui/SearchInput'
import { Stat } from '@/components/ui/Stat'
import { Card } from '@/components/ui/Card'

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

  const { data: listedItems, isLoading } = useQuery({
    queryKey: ['cluster', 'validatingwebhookconfigurations'],
    queryFn: rowsFirst(() => api.getValidatingWebhookConfigurations(false)),
  })
  const appFilter = useAppFilter('validatingwebhookconfigurations', { namespace: 'all', rows: listedItems, listKey: ['cluster', 'validatingwebhookconfigurations'] })
  const items = appFilter.rows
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
  }, [searchQuery, appFilter.app])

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
        filters: { search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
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
  }, [items, paged, sorted.length, currentPage, rowsPerPage, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['cluster', 'validatingwebhookconfigurations'], () => api.getValidatingWebhookConfigurations(true))))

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
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))]">
      <PageHead
        className="items-center shrink-0"
        title={tr('validatingWebhooks.title', 'ValidatingWebhookConfigurations')}
        description={tr('validatingWebhooks.subtitle', 'Manage validating admission webhook configurations in the cluster.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
              className="max-w-full whitespace-normal"
            >
              {tr('validatingWebhooks.create', 'Create ValidatingWebhookConfiguration')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            title={tr('validatingWebhooks.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('validatingWebhooks.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <ListFilterRow
        search={
          <SearchInput size="small"
            aria-label={tr('validatingWebhooks.searchPlaceholder', 'Search by name…')}
            placeholder={tr('validatingWebhooks.searchPlaceholder', 'Search by name…')}
            value={searchQuery}
            onValueChange={setSearchQuery}
            className="w-full"
          />
        }
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 gap-3 shrink-0">
        <Stat label={tr('validatingWebhooks.stats.total', 'Total configurations')} value={cards.total} />
        <Stat label={tr('validatingWebhooks.stats.totalWebhooks', 'Total webhooks')} value={cards.totalWebhooks} />
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('validatingWebhooks.matchCount', '{{count}} configuration{{suffix}} match.', {
            count: filtered.length,
            suffix: filtered.length === 1 ? '' : 's',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <Card ref={tableContainerRef} fill>
          <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table fixed minWidth={600}>
              <TableHead ref={theadRef}>
                <tr>
                  <Th width={400} sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')} data-col="name">{tr('validatingWebhooks.table.name', 'Name')}</Th>
                  <Th width={120} sort={sortKey === 'webhooksCount' && sortDir} onSort={() => handleSort('webhooksCount')} data-col="webhooksCount">{tr('validatingWebhooks.table.webhooks', 'Webhooks')}</Th>
                  <Th low width={100} sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')} data-col="age">{tr('validatingWebhooks.table.age', 'Age')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {paged.map((item, idx) => (
                  <tr
                        ref={idx === 0 ? firstRowRef : undefined}
                    key={item.name}
                    className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                    {...openOnPress(() => openDetail({
                      kind: 'ValidatingWebhookConfiguration',
                      name: item.name,
                      rawJson: toRawJson(item),
                    }))}
                  >
                    <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                    <td className="py-3 px-4 text-xs font-mono">{item.webhooks_count}</td>
                    <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
                  </tr>
                ))}
                {(isLoading || appFilter.reading) && <TableSkeletonRows columns={3} label={t('common.loading')} />}

                {sorted.length === 0 && !isLoading && !appFilter.reading && (
                  <TableEmptyRow colSpan={3} resource="validatingwebhookconfigurations" searching={!!searchQuery.trim() || !!appFilter.app} />
                )}
              </TableBody>
                <TableFillerRows count={rowsPerPage - paged.length} columnCount={3} />
            </Table>
          </div>
          <ListPager columnsId="cluster/validating-webhooks" currentPage={currentPage} totalPages={totalPages} total={sorted.length} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
        </Card>
      )}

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
    </PageShell>
  )
}
