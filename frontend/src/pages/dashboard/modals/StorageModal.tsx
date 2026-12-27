// Storage analysis modal — three tabs (PVCs / PVs / Topology) plus
// a namespace filter dropdown. Extracted from Dashboard.tsx; the
// parent prepares the filtered/sorted lists and topology query
// result and passes them in. The dropdown's outside-click detection
// is owned by this component (ref + useEffect) so the parent
// doesn't have to thread a ref through props. Each tab's list pages 50 at a
// time (a big cluster has thousands of claims, volumes and topology lines).

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/Badge'
import { Box } from '@/components/ui/Box'
import { FieldButton } from '@/components/ui/FieldButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'

import { ListPager } from '@/components/ui/TablePagination'
import { Dialog } from '@/components/ui/Dialog'
import { useAIContext } from '@/hooks/useAIContext'
import { buildResourceLink } from '@/utils/resourceLink'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'

import { formatBytes } from '../utils'
import { failureText } from '@/utils/failureText'
import { pageOf } from '@/utils/listPages'
import { WINDOW_PAGE } from './windowPages'
import { StoreWarnings } from '@/components/StoreWarnings'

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
  const unread = sortedPVCs.find((p: any) => p.usage_unread)?.usage_unread
  const unreadUsageText = unread === 'refused'
    ? tr('dashboard.storage.usageRefused', "You are not allowed to read this cluster's Prometheus, so usage is not shown.")
    : unread === 'off'
      ? tr('dashboard.storage.usageOff', 'No Prometheus is set up or found for this cluster (or Prometheus reads are turned off), so usage is not shown.')
      : unread ? tr('dashboard.storage.usageFailed', 'The usage could not be read from Prometheus. Try again; an admin can check the connection (Admin → Clusters → Check).') : null
  const trendUnread = sortedPVCs.some((p: any) => p.usage_trend_unread)
  const storeWarning: string | undefined = sortedPVCs.find((p: any) => p.usage_store_warning)?.usage_store_warning
  const empty = tr('common.empty', '-')

  const namespaceButton = useRef<HTMLButtonElement>(null)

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
      ...(unread ? { usage_unread: unread } : {}),
      ...(trendUnread ? { usage_trend_unread: true } : {}),
      ...(storeWarning ? { usage_store_warning: storeWarning } : {}),
      ...(sortedPVCs.some((p: any) => p.usage_blocked) ? { usage_blocked: true } : {}),
      visible_items: (pvTab ? sortedPVs : sortedPVCs).slice(0, 30).map((v) => ({
        kind: pvTab ? 'PersistentVolume' : 'PersistentVolumeClaim', name: v.name, namespace: v.namespace, status: v.status,
        capacity: v.capacity, storage_class: v.storage_class, claim: v.claim_ref ?? v.volume_name, usage_percent: v.usage?.percent,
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
    <Dialog
      size="wide"
      fill={80}
      keepChat
      footer={null}
      onClose={onClose}
      title={tr('dashboard.storage.title', 'Storage analysis')}
      subtitle={tr('dashboard.storage.subtitle', 'PV/PVC status, binding and usage (kubelet volume stats via Prometheus)')}
    >
      <div className="-mx-6 -mb-6 flex min-h-0 flex-1 flex-col">
        <div className="px-6 pb-5 border-b border-stroke-neutral-muted shrink-0">
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <Badge>
              {tr('dashboard.storage.pvcCount', 'PVC {{count}}', { count: pvcsUnread ? empty : sortedPVCs.length })}
            </Badge>
            <Badge>
              {tr('dashboard.storage.pvCount', 'PV {{count}}', { count: pvsUnread ? empty : sortedPVs.length })}
            </Badge>
            {Object.entries(pvcStatusCounts).map(([status, count]) => (
              <Badge
                key={`pvc-${status}`}
                tone={pvcTone(status)}
                title={tr('dashboard.storage.pvcStatusTitle', 'PVC status')}
              >
                {tr('dashboard.storage.pvcStatusCount', 'PVC {{status}} {{count}}', { status, count })}
              </Badge>
            ))}
            {Object.entries(pvStatusCounts).map(([status, count]) => (
              <Badge
                key={`pv-${status}`}
                tone={pvTone(status)}
                title={tr('dashboard.storage.pvStatusTitle', 'PV status')}
              >
                {tr('dashboard.storage.pvStatusCount', 'PV {{status}} {{count}}', { status, count })}
              </Badge>
            ))}
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <SegmentedControl
              className="self-start"
              aria-label={tr('dashboard.storage.title', 'Storage analysis')}
              value={activeTab}
              onValueChange={setActiveTab}
              options={[
                { value: 'pvcs', label: tr('dashboard.storage.tabs.pvcs', 'PVC') },
                { value: 'pvs', label: tr('dashboard.storage.tabs.pvs', 'PV') },
                { value: 'topology', label: tr('dashboard.storage.tabs.topology', 'Topology') },
              ]}
            />

            <FieldButton
              ref={namespaceButton}
              open={isDropdownOpen}
              onClick={() => setIsDropdownOpen(!isDropdownOpen)}
              className="w-[220px] max-w-full"
              title={tr('dashboard.storage.namespaceFilter', 'Namespace filter')}
              value={<span title={namespaceFilter}>{namespaceFilter === 'all' ? tr('dashboard.storage.allNamespaces', 'All namespaces') : namespaceFilter}</span>}
            />
            {isDropdownOpen && (
              <Menu
                aria-label={tr('dashboard.storage.namespaceFilter', 'Namespace filter')}
                anchorRef={namespaceButton}
                align="end"
                onClose={() => setIsDropdownOpen(false)}
                className="w-[220px] max-h-[340px]"
              >
                <MenuItem checked={namespaceFilter === 'all'} onSelect={() => setNamespaceFilter('all')}>
                  {tr('dashboard.storage.allNamespaces', 'All namespaces')}
                </MenuItem>
                {namespaces.map((ns) => (
                  <MenuItem key={ns} checked={namespaceFilter === ns} onSelect={() => setNamespaceFilter(ns)}>
                    {ns}
                  </MenuItem>
                ))}
              </Menu>
            )}
          </div>

          <SearchInput
            value={searchQuery}
            onValueChange={setSearchQuery}
            aria-label={activeTab === 'pvcs'
              ? tr('dashboard.storage.searchPlaceholder', 'Search (name/namespace/status/StorageClass/volume/capacity)…')
              : tr('dashboard.storage.searchPvsPlaceholder', 'Search (name/status/capacity/StorageClass/reclaim policy/claim)…')}
            placeholder={activeTab === 'pvcs'
              ? tr('dashboard.storage.searchPlaceholder', 'Search (name/namespace/status/StorageClass/volume/capacity)…')
              : tr('dashboard.storage.searchPvsPlaceholder', 'Search (name/status/capacity/StorageClass/reclaim policy/claim)…')}
            className="mt-3 w-full"
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
          {isLoading ? (
            <LoadingSection label={tr('dashboard.storage.loading', 'Loading storage data…')} className="h-full min-h-[240px] justify-center" />
          ) : listError ? (
            <ResultSection size="small"
              tone="critical"
              className="py-12 break-words"
              data-testid={`storage-${activeTab}-${classifyReadFailure(listError).refused ? 'refused' : 'failed'}`}
              title={unreadText}
            />
          ) : activeTab === 'pvcs' ? (
            sortedPVCs.length === 0 ? (
              <ResultSection size="small" className="py-12" title={searchQuery.trim() ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.storage.noPVC', 'No PVCs to display.')} />
            ) : (
              <>
              {unreadUsageText && (
                <p className="mb-2 text-xs text-fg-neutral-muted" data-testid="pvc-usage-unread">
                  {unreadUsageText}
                </p>
              )}
              {storeWarning && <StoreWarnings warnings={[storeWarning]} />}
              {trendUnread && (
                <p className="mb-2 text-xs text-fg-neutral-muted" data-testid="pvc-usage-trend-unread">
                  {tr('dashboard.storage.trendUnread', 'The growth trend could not be read from Prometheus, so no "Full in" estimate is shown.')}
                </p>
              )}
              {sortedPVCs.some((p: any) => p.usage_blocked) && (
                <p className="mb-2 text-xs text-fg-neutral-muted" data-testid="pvc-usage-blocked">
                  {tr('dashboard.storage.usageBlocked', "This metrics store is not read here until an admin fixes this cluster's registration (Admin → Clusters → Check says what to fix).")}
                </p>
              )}
              <Box padding="none" className="divide-y divide-stroke-neutral-muted overflow-hidden">
                {shown.rows.map((pvc: any) => {
                  const status = String(pvc?.status ?? 'Unknown')

                  return (
                    <div key={`${pvc.namespace}/${pvc.name}`} className="p-3 bg-bg-layer-basement/20">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={pvcTone(status)}>{status}</Badge>
                            <p className="text-sm font-medium text-fg-neutral truncate" title={pvc.name}>{pvc.name}</p>
                          </div>
                          <div className="mt-1 space-y-0.5">
                            <p className="text-xs text-fg-neutral-muted">
                              <span className="font-medium">{tr('dashboard.labels.namespaceShort', 'ns:')}</span> {pvc.namespace}
                            </p>
                            <p className="text-xs text-fg-neutral-muted">
                              {pvc.capacity || empty} · {pvc.storage_class || empty} · {tr('dashboard.storage.pvLabel', 'PV')}: {pvc.volume_name || empty}
                            </p>
                            {pvc.usage ? (
                              <div className="flex flex-wrap items-center gap-2" data-testid="pvc-usage">
                                <ProgressBar
                                  aria-label={tr('dashboard.storage.usage', 'Usage')}
                                  value={pvc.usage.percent}
                                  tone={pvc.usage.percent >= 97 ? 'critical' : pvc.usage.percent >= 85 ? 'warning' : 'brand'}
                                  className="w-32"
                                />
                                <span className={`text-xs ${pvc.usage.percent >= 97 ? 'text-fg-critical-contrast' : pvc.usage.percent >= 85 ? 'text-fg-warning-contrast' : 'text-fg-neutral'}`}>
                                  {pvc.usage.percent}% · {formatBytes(pvc.usage.used_bytes)} / {formatBytes(pvc.usage.capacity_bytes)}
                                </span>
                                {pvc.usage.fills_in_days != null && pvc.usage.fills_in_days <= 4 && (
                                  <Badge tone="critical">
                                    {tr('dashboard.storage.fillsIn', 'Full in {{days}}d', { days: pvc.usage.fills_in_days })}
                                  </Badge>
                                )}
                              </div>
                            ) : 'usage' in pvc ? (
                              <p
                                className="text-xs text-fg-neutral-subtle"
                                data-testid="pvc-usage-na"
                                title={unreadUsageText ?? tr('dashboard.storage.usageUnavailableHint', 'The CSI driver reports no volume stats, or Prometheus does not scrape the kubelet.')}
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
              </Box>
              </>
            )
          ) : activeTab === 'pvs' ? (
            sortedPVs.length === 0 ? (
              <ResultSection size="small" className="py-12" title={searchQuery.trim() ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.storage.noPV', 'No PVs to display.')} />
            ) : (
              <Box padding="none" className="divide-y divide-stroke-neutral-muted overflow-hidden">
                {shown.rows.map((pv: any) => {
                  const status = String(pv?.status ?? 'Unknown')

                  const claimNs = pv?.claim_ref?.namespace ? String(pv.claim_ref.namespace) : ''
                  const claimName = pv?.claim_ref?.name ? String(pv.claim_ref.name) : ''
                  const claim = claimNs && claimName ? `${claimNs}/${claimName}` : '-'

                  return (
                    <div key={pv.name} className="p-3 bg-bg-layer-basement/20">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={pvTone(status)}>{status}</Badge>
                            <p className="text-sm font-medium text-fg-neutral truncate" title={pv.name}>{pv.name}</p>
                          </div>
                          <div className="mt-1 space-y-0.5">
                            <p className="text-xs text-fg-neutral-muted">
                              {pv.capacity || empty} · {pv.storage_class || empty} · {tr('dashboard.storage.reclaimLabel', 'Reclaim')}: {pv.reclaim_policy || empty}
                            </p>
                            <p className="text-xs text-fg-neutral-muted">
                              <span className="font-medium">{tr('dashboard.storage.claimLabel', 'Claim')}:</span> {claim}
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </Box>
            )
          ) : (
            <div className="space-y-4">
              {storageTopology ? (
                <div className="space-y-3">
                  <Box>
                    <p className="text-sm text-fg-neutral font-medium">
                      {tr('dashboard.storage.topologyTitle', 'Storage topology')}
                    </p>
                    <p className="text-xs text-fg-neutral-muted mt-1">
                      {tr('dashboard.storage.topologySummary', 'Nodes: {{nodes}} · Edges: {{edges}}', {
                        nodes: storageTopology.nodes?.length ?? 0,
                        edges: storageTopology.edges?.length ?? 0,
                      })}
                    </p>
                  </Box>
                  {edges.length > 0 ? (
                    <Box padding="none" className="divide-y divide-stroke-neutral-muted overflow-hidden">
                      {shown.rows.map((edge: any) => (
                        <div key={edge.id} className="p-3 bg-bg-layer-basement/20">
                          <p className="text-xs text-fg-neutral break-all">
                            {edge.source} → {edge.target}
                            {edge.label ? ` · ${edge.label}` : ''}
                          </p>
                        </div>
                      ))}
                    </Box>
                  ) : (
                    <ResultSection size="small" className="py-12" title={tr('dashboard.storage.noTopologyEdges', 'No topology edges to display.')} />
                  )}
                </div>
              ) : isLoadingStorageTopology ? (
                <LoadingSection label={tr('dashboard.storage.topologyLoading', 'Loading topology…')} className="h-full min-h-[240px] justify-center" />
              ) : isStorageTopologyError ? (
                <ResultSection size="small"
                  className="py-12"
                  title={tr('dashboard.storage.topologyError', 'Could not load the topology. Try again.')}
                  description={failureText(storageTopologyError)}
                />
              ) : (
                <ResultSection size="small" className="py-12" title={tr('dashboard.storage.topologyUnavailable', 'Topology data is unavailable.')} />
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
    </Dialog>
  )
}

function pvcTone(status: string) {
  return status === 'Bound' ? 'positive' : status === 'Pending' ? 'warning' : status === 'Lost' ? 'critical' : 'informative'
}

function pvTone(status: string) {
  return status === 'Bound' ? 'positive' : status === 'Released' ? 'warning' : status === 'Failed' ? 'critical' : 'informative'
}

// What the window says when a list could not be read or was refused (kinds stay English in every locale).
function storageFailureText(tr: (key: string, fallback: string, options?: Record<string, unknown>) => string, what: string, error: unknown): string {
  const f = classifyReadFailure(error)
  return f.refused
    ? tr('dashboard.storage.listRefused', 'You may not read the {{what}}: {{reason}}', { what, reason: f.reason })
    : tr('dashboard.storage.listFailed', 'Could not read the {{what}}: {{reason}}', { what, reason: f.reason })
}
