import { useEffect, useMemo, useState, useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { api, type NetworkPolicyInfo } from '@/services/api'
import { useDescribeReads } from '@/services/pacedReads'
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
  formatDefaultDeny,
  formatPolicyTypes,
  formatSelector,
  parseAgeSeconds,
  type SortKey,
} from './networkpolicies/networkPolicyHelpers'
import { applyNetworkPolicyWatchEvent } from './networkpolicies/networkPolicyWatchNormalize'
import { NetworkPolicyFilters } from './networkpolicies/NetworkPolicyFilters'
import { NetworkPolicyTable } from './networkpolicies/NetworkPolicyTable'
import { namespaceSelect, useNamespaceParam } from '@/hooks/useNamespaceParam'
import { refreshList, useRefresh } from '@/hooks/useRefresh'
import { useAppFilter } from '@/hooks/useAppFilter'
import { RefreshFailure } from '@/components/RefreshFailure'
import { countsOf } from '@/utils/listCounts'
import { ActionButton } from '@/components/ui/ActionButton'
import { PageHead } from '@/components/ui/PageHead'
import PageShell from '@/components/ui/PageShell'
import { Stat } from '@/components/ui/Stat'
import type { Tone } from '@/components/ui/badgeTone'

type SummaryCard = [label: string, value: number | string, tone?: Tone]

export default function NetworkPolicies() {
  const queryClient = useQueryClient()
  const describes = useDescribeReads()
  const { t } = useTranslation()
  const tr = useCallback((key: string, fallback: string, options?: Record<string, any>) => t(key, { defaultValue: fallback, ...options }), [t])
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

  const { data: listedPolicies, isLoading } = useQuery({
    select: namespaceSelect(selectedNamespaces),
    queryKey: ['network', 'networkpolicies', selectedNamespace],
    queryFn: rowsFirst(() => (
      selectedNamespace === 'all'
        ? api.getAllNetworkPolicies(false)
        : api.getNetworkPolicies(selectedNamespace, false)
    )),
  })
  const appFilter = useAppFilter('networkpolicies', { namespace: selectedNamespace, rows: listedPolicies, listKey: ['network', 'networkpolicies', selectedNamespace] })
  const policies = appFilter.rows
  const { has } = usePermission()
  const writesRefused = useWritesRefusedIn()
  const canCreate = has('resource.networkpolicy.create') && !writesRefused(selectedNamespace)

  useKubeWatchList({
    enabled: true,
    queryKey: ['network', 'networkpolicies', selectedNamespace],
    path: selectedNamespace === 'all'
      ? '/api/v1/networkpolicies'
      : `/api/v1/namespaces/${selectedNamespace}/networkpolicies`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyNetworkPolicyWatchEvent(prev as NetworkPolicyInfo[] | undefined, event),
    gatherEveryMs: LIST_GATHER_MS,
    onEvent: (event) => {
      if (event?.type === 'DELETED') return
      const name = event?.object?.name || event?.object?.metadata?.name
      const ns = event?.object?.namespace || event?.object?.metadata?.namespace
      if (name && ns) {
        describes.changed(['networkpolicy-describe', ns, name])
      }
    },
  })

  const filteredPolicies = useMemo(() => {
    if (!Array.isArray(policies)) return [] as NetworkPolicyInfo[]
    if (!searchQuery.trim()) return policies
    const q = searchQuery.toLowerCase()
    return policies.filter((policy) => (
      policy.name.toLowerCase().includes(q)
      || policy.namespace.toLowerCase().includes(q)
      || formatSelector(policy).toLowerCase().includes(q)
      || formatPolicyTypes(policy).toLowerCase().includes(q)
      || String(policy.ingress_rules || 0).includes(q)
      || String(policy.egress_rules || 0).includes(q)
      || formatDefaultDeny(policy).toLowerCase().includes(q)
    ))
  }, [policies, searchQuery])

  const summary = useMemo(() => {
    const total = filteredPolicies.length
    let defaultDenyIngress = 0
    let defaultDenyEgress = 0
    let selectsAllPods = 0

    for (const policy of filteredPolicies) {
      if (policy.default_deny_ingress) defaultDenyIngress += 1
      if (policy.default_deny_egress) defaultDenyEgress += 1
      if (policy.selects_all_pods) selectsAllPods += 1
    }

    return { total, defaultDenyIngress, defaultDenyEgress, selectsAllPods }
  }, [filteredPolicies])
  const cards = countsOf(policies, summary)

  const summaryCards = useMemo<SummaryCard[]>(
    () => [
      [tr('networkPoliciesPage.stats.total', 'Total'), cards.total],
      [tr('networkPoliciesPage.stats.defaultDenyIngress', 'Default deny Ingress'), cards.defaultDenyIngress],
      [tr('networkPoliciesPage.stats.defaultDenyEgress', 'Default deny Egress'), cards.defaultDenyEgress],
      [tr('networkPoliciesPage.stats.selectsAllPods', 'Selects all Pods'), cards.selectsAllPods],
    ],
    [cards.defaultDenyEgress, cards.defaultDenyIngress, cards.selectsAllPods, cards.total, tr],
  )

  const sortedPolicies = useMemo(() => {
    if (!sortKey) return filteredPolicies
    const list = [...filteredPolicies]

    const getValue = (policy: NetworkPolicyInfo): string | number => {
      switch (sortKey) {
        case 'name':
          return policy.name
        case 'namespace':
          return policy.namespace
        case 'podSelector':
          return formatSelector(policy)
        case 'types':
          return formatPolicyTypes(policy)
        case 'ingressRules':
          return policy.ingress_rules || 0
        case 'egressRules':
          return policy.egress_rules || 0
        case 'defaultDeny':
          return formatDefaultDeny(policy)
        case 'age':
          return parseAgeSeconds(policy.created_at)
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
  }, [filteredPolicies, sortDir, sortKey])

  const { containerRef: tableContainerRef, bodyRef: tableBodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({
    recalculationKey: sortedPolicies.length,
  })
  const totalPages = Math.max(1, Math.ceil(sortedPolicies.length / rowsPerPage))

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, selectedNamespace, selectedNamespaces, appFilter.app])

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages)
  }, [currentPage, totalPages])

  const pagedPolicies = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage
    return sortedPolicies.slice(start, start + rowsPerPage)
  }, [sortedPolicies, currentPage, rowsPerPage])

  // 플로팅 AI 위젯용 스냅샷
  const aiSnapshot = useMemo(() => {
    if (!Array.isArray(policies)) return null
    const nsLabel = selectedNamespaces.length > 1 ? selectedNamespaces.join(', ') : selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    const total = policies.length
    const denyAll = policies.filter((p) => p.default_deny_ingress || p.default_deny_egress).length
    return {
      source: 'base' as const,
      summary: `${nsLabel} NetworkPolicy: ${total}${denyAll ? ` (default-deny ${denyAll})` : ''}`,
      data: {
        filters: { namespace: selectedNamespaces.length > 1 ? selectedNamespaces.join(',') : selectedNamespace, search: searchQuery || undefined, ...appFilter.ai.filters },
        ...appFilter.ai.data,
        stats: { total, default_deny: denyAll },
        ...summarizeList(pagedPolicies as unknown as Record<string, unknown>[], {
          total: sortedPolicies.length,
          currentPage,
          pageSize: rowsPerPage,
          topN: rowsPerPage,
          pickFields: ['name', 'namespace', 'policy_types', 'ingress_rules', 'egress_rules', 'default_deny_ingress', 'default_deny_egress'],
          linkBuilder: (p) => {
            const pol = p as unknown as NetworkPolicyInfo
            return buildResourceLink('NetworkPolicy', pol.namespace, pol.name)
          },
        }),
      },
    }
  }, [policies, pagedPolicies, sortedPolicies.length, currentPage, rowsPerPage, selectedNamespace, selectedNamespaces, searchQuery, appFilter.ai])

  useAIContext(aiSnapshot, [aiSnapshot])

  const { refresh: handleRefresh, refreshing: isRefreshing, failure: refreshFailure } = useRefresh(() =>
    appFilter.refresh(() => refreshList(queryClient, ['network', 'networkpolicies', selectedNamespace], () => selectedNamespace === 'all'
      ? api.getAllNetworkPolicies(true)
      : api.getNetworkPolicies(selectedNamespace, true))))

  const createNetworkPolicyYamlTemplate = useMemo(() => {
    const ns = selectedNamespace !== 'all' ? selectedNamespace : 'default'
    return `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-sample
  namespace: ${ns}
spec:
  podSelector:
    matchLabels:
      app: sample
  policyTypes:
    - Ingress
  ingress:
    - from:
        - namespaceSelector: {}
`
  }, [selectedNamespace])

  const showNamespaceColumn = selectedNamespace === 'all'

  return (
    <PageShell className="h-[calc(100vh-var(--spacing)*16-var(--app-bar-h,0px))] gap-4">
      <PageHead
        className="items-center shrink-0"
        title={tr('networkPoliciesPage.title', 'NetworkPolicies')}
        description={tr('networkPoliciesPage.subtitle', 'Inspect and manage NetworkPolicy resources across namespaces.')}
        actions={<>
          {canCreate && (
            <ActionButton
              variant="brandSolid"
              onClick={() => setCreateDialogOpen(true)}
              prefixIcon={<Plus className="w-4 h-4" />}
            >
              {tr('networkPoliciesPage.create', 'Create NetworkPolicy')}
            </ActionButton>
          )}
          <ActionButton
            onClick={handleRefresh}
            disabled={isRefreshing}
            title={tr('networkPoliciesPage.refreshTitle', 'Force refresh')}
            loading={isRefreshing}
            prefixIcon={<RefreshCw className="w-4 h-4" />}
          >
            {tr('networkPoliciesPage.refresh', 'Refresh')}
          </ActionButton>
        </>}
      />

      <RefreshFailure failure={refreshFailure} />

      <NetworkPolicyFilters
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        setSelectedNamespace={setSelectedNamespace}
        selectedNamespaces={selectedNamespaces}
        namespaces={namespaces}
        searchPlaceholder={tr('networkPoliciesPage.searchPlaceholder', 'Search network policies by name, namespace, pod selector, policy type, rule count or default deny…')}
        allNamespacesLabel={tr('networkPoliciesPage.allNamespaces', 'All namespaces')}
        app={appFilter.picker}
      />

      {appFilter.notes}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 shrink-0">
        {summaryCards.map(([label, value, tone]) => (
          <Stat key={label} label={label} value={value} tone={tone} />
        ))}
      </div>

      {searchQuery && (
        <p className="text-sm text-fg-neutral-muted shrink-0">
          {tr('networkPoliciesPage.matchCount', '{{count}} network polic{{suffix}} match.', {
            count: filteredPolicies.length,
            suffix: filteredPolicies.length === 1 ? 'y' : 'ies',
          })}
        </p>
      )}

      {!appFilter.failed && (
        <NetworkPolicyTable
          pagedPolicies={pagedPolicies}
          sortedPoliciesLength={sortedPolicies.length}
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
          title={tr('networkPoliciesPage.createTitle', 'Create NetworkPolicy from YAML')}
          initialYaml={createNetworkPolicyYamlTemplate}
          namespace={selectedNamespace !== 'all' ? selectedNamespace : undefined}
          onClose={() => setCreateDialogOpen(false)}
          onCreated={() => {
            queryClient.invalidateQueries({ queryKey: ['network', 'networkpolicies'] })
          }}
        />
      )}
    </PageShell>
  )
}
