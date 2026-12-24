// Storage analysis modal — three tabs (PVCs / PVs / Topology) plus
// a namespace filter dropdown. Extracted from Dashboard.tsx; the
// parent prepares the filtered/sorted lists and topology query
// result and passes them in. The dropdown's outside-click detection
// is owned by this component (ref + useEffect) so the parent
// doesn't have to thread a ref through props. Each tab's list pages 50 at a
// time (a big cluster has thousands of claims, volumes and topology lines).

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle, ChevronDown, RefreshCw, Search, X } from 'lucide-react'

import { ListPager } from '@/components/ListPager'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useAIContext } from '@/hooks/useAIContext'
import { buildResourceLink } from '@/utils/resourceLink'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'

import { formatBytes } from '../utils'
import { failureText } from '@/utils/failureText'
import { useDismiss } from '@/hooks/useDismiss'
import { pageOf } from '@/utils/listPages'
import { WINDOW_PAGE } from './windowPages'

interface Props {
  open: boolean
  onClose: () => void

  // Sorted lists prepared by parent
  sortedPVCs: any[]
  sortedPVs: any[]
  pvcStatusCounts: Record<string, number>
  pvStatusCounts: Record<string, number>

  // Tab + namespace filter
  activeTab: 'pvcs' | 'pvs' | 'topology'
  setActiveTab: (t: 'pvcs' | 'pvs' | 'topology') => void
  namespaceFilter: string
  setNamespaceFilter: (ns: string) => void
  namespaces: string[]
  isDropdownOpen: boolean
  setIsDropdownOpen: (b: boolean) => void

  // Search
  searchQuery: string
  setSearchQuery: (q: string) => void

  // Loading + topology
  isLoading: boolean
  storageTopology: any
  isLoadingStorageTopology: boolean
  isStorageTopologyError: boolean
  storageTopologyError: unknown
  // the PVC and PV lists that were not read (null while their rows show)
  listErrors?: { pvcs: unknown; pvs: unknown }
}

export function StorageModal({
  open,
  onClose,
  sortedPVCs,
  sortedPVs,
  pvcStatusCounts,
  pvStatusCounts,
  activeTab,
  setActiveTab,
  namespaceFilter,
  setNamespaceFilter,
  namespaces,
  isDropdownOpen,
  setIsDropdownOpen,
  searchQuery,
  setSearchQuery,
  isLoading,
  storageTopology,
  isLoadingStorageTopology,
  isStorageTopologyError,
  storageTopologyError,
  listErrors,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const na = tr('common.notAvailable', 'N/A')
  const empty = tr('common.empty', '-')

  // Outside-click → close namespace dropdown.
  const dropdownRef = useRef<HTMLDivElement>(null)
  useDismiss(isDropdownOpen, dropdownRef, setIsDropdownOpen)

  const pvTab = activeTab === 'pvs'
  // the active tab's list that could not be read, said as the window says it (below)
  const listError = !isLoading && activeTab !== 'topology' ? (pvTab ? listErrors?.pvs : listErrors?.pvcs) ?? null : null
  const topologyError = activeTab === 'topology' && !isLoadingStorageTopology && isStorageTopologyError ? storageTopologyError : null
  const unreadError = listError ?? topologyError
  // a list that did not read is told as that wherever its count would be, never as 0 of them
  const pvcsUnread = listErrors?.pvcs ?? null
  const pvsUnread = listErrors?.pvs ?? null
  const otherFailure = {
    ...(pvcsUnread && !(listError && !pvTab) ? failureFields('pvcs', pvcsUnread) : {}),
    ...(pvsUnread && !(listError && pvTab) ? failureFields('pvs', pvsUnread) : {}),
  }
  const unreadText = unreadError ? storageFailureText(tr, activeTab === 'topology' ? 'topology' : pvTab ? 'PVs' : 'PVCs', unreadError) : null
  useAIContext(open && unreadError ? {
    source: 'StorageModal',
    summary: `storage analysis — ${unreadText} (${activeTab} tab)`,
    data: { filters: { tab: activeTab, namespace: namespaceFilter }, ...failureFields('', unreadError), ...otherFailure },
  } : null, [open, unreadError, unreadText, activeTab, namespaceFilter, pvcsUnread, pvsUnread])
  useAIContext(open && !isLoading && !unreadError ? {
    source: 'StorageModal',
    summary: `storage analysis — PVC: ${pvcsUnread ? 'not read' : sortedPVCs.length}, PV: ${pvsUnread ? 'not read' : sortedPVs.length} (${activeTab} tab${namespaceFilter !== 'all' ? `, ${namespaceFilter}` : ''})`,
    data: {
      filters: { tab: activeTab, namespace: namespaceFilter, search: searchQuery || undefined },
      ...(pvcsUnread ? {} : { pvc_status_counts: pvcStatusCounts }),
      ...(pvsUnread ? {} : { pv_status_counts: pvStatusCounts }),
      ...otherFailure,
      visible_items: (pvTab ? sortedPVs : sortedPVCs).slice(0, 30).map((v) => ({
        kind: pvTab ? 'PersistentVolume' : 'PersistentVolumeClaim', name: v.name, namespace: v.namespace, status: v.status,
        capacity: v.capacity, storage_class: v.storage_class, claim: v.claim_ref ?? v.volume_name,
        _link: buildResourceLink(pvTab ? 'PersistentVolume' : 'PersistentVolumeClaim', v.namespace, v.name),
      })),
    },
  } : null, [open, isLoading, unreadError, sortedPVCs, sortedPVs, activeTab, namespaceFilter, searchQuery, pvcStatusCounts, pvStatusCounts, pvcsUnread, pvsUnread])

  // the tab's list a page at a time; another tab, search or namespace, or the window opened again, starts at the first
  const [page, setPage] = useState(1)
  useEffect(() => setPage(1), [open, activeTab, searchQuery, namespaceFilter])
  const edges: any[] = Array.isArray(storageTopology?.edges) ? storageTopology.edges : []
  const tabList: any[] = activeTab === 'pvcs' ? sortedPVCs : activeTab === 'pvs' ? sortedPVs : edges
  const shown = pageOf(tabList, page, WINDOW_PAGE)
  const listShown = !isLoading && (activeTab !== 'topology' || !!storageTopology)

  if (!open) return null

  return (
    <ModalOverlay onClose={onClose}>
      <div
        className="bg-slate-800 rounded-xl border border-hairline shadow-xl max-w-5xl w-full h-[80vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-5 border-b border-hairline shrink-0">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                {tr('dashboard.storage.title', 'Storage analysis')}
              </h2>
              <p className="text-sm text-slate-400">
                {tr('dashboard.storage.subtitle', 'Review PV/PVC status and binding state')}
              </p>
            </div>
            <button
              onClick={onClose}
              className="p-2 hover:bg-slate-700 rounded-lg transition-colors hit-area-40"
              aria-label={tr('common.close', 'Close')}
            >
              <X className="w-5 h-5 text-slate-400" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 mb-4">
            <span className="badge badge-neutral">
              {tr('dashboard.storage.pvcCount', 'PVC {{count}}', { count: pvcsUnread ? empty : sortedPVCs.length })}
            </span>
            <span className="badge badge-neutral">
              {tr('dashboard.storage.pvCount', 'PV {{count}}', { count: pvsUnread ? empty : sortedPVs.length })}
            </span>
            {Object.entries(pvcStatusCounts).map(([status, count]) => (
              <span
                key={`pvc-${status}`}
                className={`badge ${status === 'Bound' ? 'badge-success' : status === 'Pending' ? 'badge-warning' : status === 'Lost' ? 'badge-error' : 'badge-info'}`}
                title={tr('dashboard.storage.pvcStatusTitle', 'PVC status')}
              >
                {tr('dashboard.storage.pvcStatusCount', 'PVC {{status}} {{count}}', { status, count })}
              </span>
            ))}
            {Object.entries(pvStatusCounts).map(([status, count]) => (
              <span
                key={`pv-${status}`}
                className={`badge ${status === 'Bound' ? 'badge-success' : status === 'Available' ? 'badge-info' : status === 'Released' ? 'badge-warning' : status === 'Failed' ? 'badge-error' : 'badge-info'}`}
                title={tr('dashboard.storage.pvStatusTitle', 'PV status')}
              >
                {tr('dashboard.storage.pvStatusCount', 'PV {{status}} {{count}}', { status, count })}
              </span>
            ))}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setActiveTab('pvcs')}
                className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${activeTab === 'pvcs' ? 'bg-primary-600 text-white' : 'bg-slate-700 hover:bg-slate-600 text-slate-200'}`}
              >
                {tr('dashboard.storage.tabs.pvcs', 'PVC')}
              </button>
              <button
                onClick={() => setActiveTab('pvs')}
                className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${activeTab === 'pvs' ? 'bg-primary-600 text-white' : 'bg-slate-700 hover:bg-slate-600 text-slate-200'}`}
              >
                {tr('dashboard.storage.tabs.pvs', 'PV')}
              </button>
              <button
                onClick={() => setActiveTab('topology')}
                className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${activeTab === 'topology' ? 'bg-primary-600 text-white' : 'bg-slate-700 hover:bg-slate-600 text-slate-200'}`}
              >
                {tr('dashboard.storage.tabs.topology', 'Topology')}
              </button>
            </div>

            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                aria-expanded={isDropdownOpen}
                className="h-10 px-4 bg-slate-900 hover:bg-slate-700 text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors flex items-center gap-2 w-[220px] max-w-full justify-between"
                title={tr('dashboard.storage.namespaceFilter', 'Namespace filter')}
              >
                <span className="text-sm font-medium truncate min-w-0" title={namespaceFilter}>
                  {namespaceFilter === 'all'
                    ? tr('dashboard.storage.allNamespaces', 'All namespaces')
                    : namespaceFilter}
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 transition-transform motion-reduce:transition-none ${isDropdownOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {isDropdownOpen && (
                <div className="absolute top-full right-0 mt-2 w-full bg-slate-700 border border-slate-600 rounded-lg shadow-xl z-50 max-h-[340px] overflow-y-auto">
                  <button
                    onClick={() => {
                      setNamespaceFilter('all')
                      setIsDropdownOpen(false)
                    }}
                    className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 first:rounded-t-lg"
                  >
                    {namespaceFilter === 'all' && (
                      <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
                    )}
                    <span className={namespaceFilter === 'all' ? 'font-medium' : ''}>
                      {tr('dashboard.storage.allNamespaces', 'All namespaces')}
                    </span>
                  </button>
                  {namespaces.map((ns) => (
                    <button
                      key={ns}
                      onClick={() => {
                        setNamespaceFilter(ns)
                        setIsDropdownOpen(false)
                      }}
                      className="w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-slate-600 transition-colors flex items-center gap-2 last:rounded-b-lg"
                    >
                      {namespaceFilter === ns && (
                        <CheckCircle className="w-4 h-4 text-primary-400 shrink-0" />
                      )}
                      <span className={namespaceFilter === ns ? 'font-medium' : ''}>{ns}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="relative mt-3">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder={activeTab === 'pvcs'
                ? tr('dashboard.storage.searchPlaceholder', 'Search (name/namespace/status/StorageClass/volume/capacity)...')
                : tr('dashboard.storage.searchPvsPlaceholder', 'Search (name/status/capacity/StorageClass/reclaim policy/claim)...')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-10 pl-10 pr-10 bg-slate-900 text-sm text-ink rounded-lg border border-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 focus:border-primary-500 transition-colors"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 transform -translate-y-1/2 p-1 hover:bg-slate-600 rounded-sm transition-colors"
                aria-label={tr('common.clearSearch', 'Clear the search')}
              >
                <X className="w-4 h-4 text-slate-400" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[240px]">
              <RefreshCw className="w-7 h-7 text-primary-400 animate-spin mb-3" />
              <p className="text-slate-400">
                {tr('dashboard.storage.loading', 'Loading storage data...')}
              </p>
            </div>
          ) : listError ? (
            <div className="text-center py-12 text-sm text-red-300 break-words" role="alert" data-testid={`storage-${activeTab}-${classifyReadFailure(listError).refused ? 'refused' : 'failed'}`}>
              {unreadText}
            </div>
          ) : activeTab === 'pvcs' ? (
            sortedPVCs.length === 0 ? (
              <div className="text-center py-12">
                <p className="text-slate-400">{searchQuery.trim() ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.storage.noPVC', 'No PVCs to display')}</p>
              </div>
            ) : (
              <>
              {sortedPVCs.some((p: any) => p.usage_blocked) && (
                <p className="mb-2 text-xs text-slate-400" data-testid="pvc-usage-blocked">
                  {tr('dashboard.storage.usageBlocked', "This metrics store is not read here until an admin fixes this cluster's registration (Admin → Clusters → Check says what to fix).")}
                </p>
              )}
              <div className="divide-y divide-slate-700 rounded-lg border border-slate-700 overflow-hidden">
                {shown.rows.map((pvc: any) => {
                  const status = String(pvc?.status ?? 'Unknown')
                  const badge =
                    status === 'Bound'
                      ? 'badge-success'
                      : status === 'Pending'
                        ? 'badge-warning'
                        : status === 'Lost'
                          ? 'badge-error'
                          : 'badge-info'

                  return (
                    <div key={`${pvc.namespace}/${pvc.name}`} className="p-3 bg-slate-900/20">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`badge ${badge}`}>{status}</span>
                            <p className="text-sm font-medium text-ink truncate" title={pvc.name}>{pvc.name}</p>
                          </div>
                          <div className="mt-1 space-y-0.5">
                            <p className="text-xs text-slate-400">
                              <span className="font-medium">{tr('dashboard.labels.namespaceShort', 'ns:')}</span> {pvc.namespace}
                            </p>
                            <p className="text-xs text-slate-400">
                              {pvc.capacity || empty} · {pvc.storage_class || empty} · {tr('dashboard.storage.pvLabel', 'PV')}: {pvc.volume_name || empty}
                            </p>
                            {pvc.usage ? (
                              <div className="flex flex-wrap items-center gap-2" data-testid="pvc-usage">
                                <div className="h-1.5 w-32 rounded bg-slate-700 overflow-hidden" role="progressbar" aria-valuenow={pvc.usage.percent} aria-valuemin={0} aria-valuemax={100}>
                                  <div
                                    className={`h-full ${pvc.usage.percent >= 97 ? 'bg-red-500' : pvc.usage.percent >= 85 ? 'bg-yellow-400' : 'bg-primary-bright'}`}
                                    style={{ width: `${Math.min(100, pvc.usage.percent)}%` }}
                                  />
                                </div>
                                <span className={`text-xs ${pvc.usage.percent >= 97 ? 'text-red-300' : pvc.usage.percent >= 85 ? 'text-yellow-300' : 'text-slate-300'}`}>
                                  {pvc.usage.percent}% · {formatBytes(pvc.usage.used_bytes)} / {formatBytes(pvc.usage.capacity_bytes)}
                                </span>
                                {pvc.usage.fills_in_days != null && pvc.usage.fills_in_days <= 4 && (
                                  <span className="badge badge-error">
                                    {tr('dashboard.storage.fillsIn', 'Full in {{days}}d', { days: pvc.usage.fills_in_days })}
                                  </span>
                                )}
                              </div>
                            ) : 'usage' in pvc ? (
                              <p
                                className="text-xs text-slate-500"
                                data-testid="pvc-usage-na"
                                title={tr('dashboard.storage.usageUnavailableHint', 'The CSI driver reports no volume stats, or Prometheus does not scrape the kubelet')}
                              >
                                {tr('dashboard.storage.usage', 'Usage')}: {na}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
              </>
            )
          ) : activeTab === 'pvs' ? (
            sortedPVs.length === 0 ? (
              <div className="text-center py-12">
                <p className="text-slate-400">{searchQuery.trim() ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.storage.noPV', 'No PVs to display')}</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-700 rounded-lg border border-slate-700 overflow-hidden">
                {shown.rows.map((pv: any) => {
                  const status = String(pv?.status ?? 'Unknown')
                  const badge =
                    status === 'Bound'
                      ? 'badge-success'
                      : status === 'Available'
                        ? 'badge-info'
                        : status === 'Released'
                          ? 'badge-warning'
                          : status === 'Failed'
                            ? 'badge-error'
                            : 'badge-info'

                  const claimNs = pv?.claim_ref?.namespace ? String(pv.claim_ref.namespace) : ''
                  const claimName = pv?.claim_ref?.name ? String(pv.claim_ref.name) : ''
                  const claim = claimNs && claimName ? `${claimNs}/${claimName}` : '-'

                  return (
                    <div key={pv.name} className="p-3 bg-slate-900/20">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`badge ${badge}`}>{status}</span>
                            <p className="text-sm font-medium text-ink truncate" title={pv.name}>{pv.name}</p>
                          </div>
                          <div className="mt-1 space-y-0.5">
                            <p className="text-xs text-slate-400">
                              {pv.capacity || empty} · {pv.storage_class || empty} · {tr('dashboard.storage.reclaimLabel', 'Reclaim')}: {pv.reclaim_policy || empty}
                            </p>
                            <p className="text-xs text-slate-400">
                              <span className="font-medium">{tr('dashboard.storage.claimLabel', 'Claim')}:</span> {claim}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          ) : (
            <div className="space-y-4">
              {storageTopology ? (
                <div className="space-y-3">
                  <div className="p-4 rounded-lg border border-slate-700 bg-slate-900/20">
                    <p className="text-sm text-slate-200 font-medium">
                      {tr('dashboard.storage.topologyTitle', 'Storage topology')}
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      {tr('dashboard.storage.topologySummary', 'Nodes: {{nodes}} · Edges: {{edges}}', {
                        nodes: storageTopology.nodes?.length ?? 0,
                        edges: storageTopology.edges?.length ?? 0,
                      })}
                    </p>
                  </div>
                  {edges.length > 0 ? (
                    <div className="divide-y divide-slate-700 rounded-lg border border-slate-700 overflow-hidden">
                      {shown.rows.map((edge: any) => (
                        <div key={edge.id} className="p-3 bg-slate-900/20">
                          <p className="text-xs text-slate-300 break-all">
                            {edge.source} → {edge.target}
                            {edge.label ? ` · ${edge.label}` : ''}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-12">
                      <p className="text-slate-400">
                        {tr('dashboard.storage.noTopologyEdges', 'No topology edges to display')}
                      </p>
                    </div>
                  )}
                </div>
              ) : isLoadingStorageTopology ? (
                <div className="flex flex-col items-center justify-center h-full min-h-[240px]">
                  <RefreshCw className="w-7 h-7 text-primary-400 animate-spin mb-3" />
                  <p className="text-slate-400">{tr('dashboard.storage.topologyLoading', 'Loading topology...')}</p>
                </div>
              ) : isStorageTopologyError ? (
                <div className="text-center py-12">
                  <p className="text-slate-400">{tr('dashboard.storage.topologyError', 'Failed to load topology')}</p>
                  <p className="text-xs text-slate-500 mt-2">
                    {failureText(storageTopologyError)}
                  </p>
                </div>
              ) : (
                <div className="text-center py-12">
                  <p className="text-slate-400">
                    {tr('dashboard.storage.topologyUnavailable', 'Topology data is unavailable')}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
        {listShown && (
          <ListPager
            currentPage={shown.page}
            totalPages={shown.pages}
            total={tabList.length}
            rowsPerPage={WINDOW_PAGE}
            onPageChange={setPage}
            showPageSize={false}
            testId="storage-pager"
          />
        )}
      </div>
    </ModalOverlay>
  )
}

// What the window says when a list could not be read or was refused (kinds stay English in every locale).
function storageFailureText(tr: (key: string, fallback: string, options?: Record<string, unknown>) => string, what: string, error: unknown): string {
  const f = classifyReadFailure(error)
  return f.refused
    ? tr('dashboard.storage.listRefused', 'You may not read the {{what}}: {{reason}}', { what, reason: f.reason })
    : tr('dashboard.storage.listFailed', 'Could not read the {{what}}: {{reason}}', { what, reason: f.reason })
}
