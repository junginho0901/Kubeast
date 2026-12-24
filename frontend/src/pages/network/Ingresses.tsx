import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type IngressInfo } from '@/services/api'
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
  formatAddresses,
  formatBackends,
  formatHosts,
  formatRules,
  parseAgeSeconds,
  type SortKey,
} from './ingresses/ingressHelpers'
import { applyIngressWatchEvent } from './ingresses/ingressWatchNormalize'
import { IngressFilters } from './ingresses/IngressFilters'
import { IngressTable } from './ingresses/IngressTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'

export default function Ingresses() {
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNamespace, setSelectedNamespace, selectedNamespaces] = useNamespaceParam()
  const [sortKey, setSortKey] = useState<SortKey>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [currentPage, setCurrentPage] = useState(1)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)

  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
    staleTime: 30000,
  })

  const { data: ingresses, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['network', 'ingresses', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllIngresses(false)
        : api.getIngresses(selectedNamespace, false)
    )),
  })
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.ingress.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['network', 'ingresses', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/ingresses'
      : `/api/v1/namespaces/${selectedNamespace}/ingresses`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyIngressWatchEvent(prev as IngressInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
  })

  const filteredIngresses = useMemo(() => {
    if (!Array.isArray(ingresses)) return [] as IngressInfo[]
    if (!searchQuery.trim()) return ingresses
    const q = searchQuery.toLowerCase()
    return ingresses.filter((ing) => (
      ing.name.toLowerCase().includes(q)
      || ing.namespace.toLowerCase().includes(q)
      || String(ing.class || '').toLowerCase().includes(q)
      || formatHosts(ing).toLowerCase().includes(q)
      || formatBackends(ing).toLowerCase().includes(q)
      || formatAddresses(ing).toLowerCase().includes(q)
      || formatRules(ing).toLowerCase().includes(q)
    ))
  }, [ingresses, searchQuery])

  const summary = useMemo(() => {
    const total = filteredIngresses.length
    let withClass = 0
    let withTls = 0
    let withAddress = 0

    for (const ing of filteredIngresses) {
      if (ing.class) withClass += 1
      if (Array.isArray(ing.tls) && ing.tls.length > 0) withTls += 1
      if (Array.isArray(ing.addresses) && ing.addresses.length > 0) withAddress += 1
    }

    return { total, withClass, withTls, withAddress }
  }, [filteredIngresses])
  const cards = countsOf(ingresses, summary)

  const sortedIngresses = useMemo(() => {
    if (!sortKey) return filteredIngresses
    const list = [...filteredIngresses]

    const getValue = (ing: IngressInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return ing.name
        case 'namespace':
          return ing.namespace
        case 'class':
          return ing.class || ''
        case 'hosts':
          return formatHosts(ing)
        case 'backends':
          return formatBackends(ing)
        case 'addresses':
          return formatAddresses(ing)
        case 'age':
          return parseAgeSeconds(ing.created_at)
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
  }, [filteredIngresses, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedIngresses.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedIngresses.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedIngresses = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedIngresses.slice(start, start + rowsPerPage)
  }, [sortedIngresses, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(ingresses)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = ingresses.length
    const noAddress = ingresses.filter((i) => !i.addresses || i.addresses.length === 0).length
    const prefix = noAddress > 0 ? '⚠️ ' : ''
    return {
      source: 'base' as const,
      summary: `${prefix}${nsLabel} Ingress: ${total}${noAddress ? ` (address unassigned ${noAddress})` : ''}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined },
        stats: { total, no_address: noAddress },
        ...summarizeList(pagedIngresses as unknown as Record<string, unknown>[], {
          total: sortedIngresses.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'class', 'hosts', 'backends', 'addresses'],
          filterProblematic: (i) => {
            const ing = i as unknown as IngressInfo
            return !ing.addresses || ing.addresses.length === 0
          },
          linkBuilder: (i) => {
            const ing = i as unknown as IngressInfo
            return buildResourceLink('Ingress', ing.namespace, ing.name)
          },
        }),
      },
    }
  }, [ingresses, pagedIngresses, sortedIngresses.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    refreshList(queryClient, ['network', 'ingresses', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllIngresses(true)
      : api.getIngresses(selectedNamespace, true)))

  const createIngressYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: sample-ingress
  namespace: ${ns}
spec:
  ingressClassName: nginx
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: sample-service
                port:
                  number: 80
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <div className="flex flex-col h-[calc(100vh-4rem-var(--app-bar-h,0px))] gap-4">
      <div className="page-head items-center shrink-0">
        <div>
          <h1 className="text-3xl font-semibold text-ink">{tr('ingressesPage.title', 'Ingresses')}</h1>
          <p className="mt-1 text-sm text-slate-400">{tr('ingressesPage.subtitle', 'Inspect and manage Ingresses across namespaces.')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreate && (
            <button
              type="button"
              onClick={() => setCreateDialogOpen(true)}
              className="btn btn-primary flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {tr('ingressesPage.create', 'Create Ingress')}
            </button>
          )}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('ingressesPage.refreshTitle', 'Force refresh')}
            className="btn btn-primary flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            {tr('ingressesPage.refresh', 'Refresh')}
          </button>
        </div>
      </div>

      <RefreshFailure failure={refreshFailure} />

      <IngressFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('ingressesPage.searchPlaceholder', 'Search ingresses by name, namespace, class, host, backend, address or rule...')}
        allNamespacesLabel={tr('ingressesPage.allNamespaces', 'All namespaces')}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('ingressesPage.stats.total', 'Total')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.total}</p>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('ingressesPage.stats.withClass', 'With class')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.withClass}</p>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('ingressesPage.stats.withTls', 'With TLS')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.withTls}</p>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3">
          <p className="text-xs leading-4 break-words text-slate-400">{tr('ingressesPage.stats.withAddress', 'With address')}</p>
          <p className="text-lg text-ink font-semibold mt-1">{cards.withAddress}</p>
        </div>
      </div>

      {searchQuery && (
        <p className="text-sm text-slate-400 shrink-0">
          {tr('ingressesPage.matchCount', '{{count}} ingress{{suffix}} match.', {
            count: filteredIngresses.length,
            suffix: filteredIngresses.length === 1 ? '' : 'es',
          })}
        </p>
      )}

      <IngressTable
        pagedIngresses={pagedIngresses}
        sortedIngressesLength={sortedIngresses.length}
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

      {createDialogOpen && (
        <ResourceYamlCreateDialog
          title={tr('ingressesPage.createTitle', 'Create Ingress from YAML')}
          initialYaml={createIngressYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : 'default'}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['network', 'ingresses'] })
          }}
        />
      )}
    </div>
  )
}
