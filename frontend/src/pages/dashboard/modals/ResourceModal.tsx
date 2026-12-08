// Resource list modal — opened when a stat card on the Dashboard is
// clicked (Namespaces / Pods / Services / Deployments / PVCs / Nodes).
// Each branch renders a different list shape; the parent prepares the
// filtered list for the current resource type and passes it as
// `filteredResources`, shown 50 a page.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Box, CheckCircle, RefreshCw, Search, X, XCircle } from 'lucide-react'

import { ListPager } from '@/components/ListPager'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAIContext } from '@/hooks/useAIContext'
import { nodeStatusBadge, nodeStatusParts } from '@/utils/nodeStatus'
import { classifyReadFailure, failureFields } from '@/utils/aiContext/readFailure'
import type { NamespaceCounts } from '../namespaceCounts'
import { buildResourceLink } from '@/utils/resourceLink'
import type { ResourceType } from '../types'
import { podWindowAIFields, podWindowBadge } from './podWindowBadge'
import { openOnPress } from '@/components/openOnPress'

const ITEMS_PER_PAGE = 50

const KIND_BY_TYPE: Record<ResourceType, string> = {
  namespaces: 'Namespace', pods: 'Pod', services: 'Service', deployments: 'Deployment', pvcs: 'PersistentVolumeClaim', nodes: 'Node',
}

interface SelectedStat {
  name: string
  icon: any
  color?: string
  bgColor?: string
}

interface Props {
  selectedResourceType: ResourceType | null
  onClose: () => void
  selectedStat: SelectedStat | undefined
  isLoading: boolean
  // the list was not read (refused or failed): the window says why where its rows would be, never "None" or a count
  listError?: unknown
  resourceCount: number
  searchQuery: string
  setSearchQuery: (q: string) => void
  filteredResources: any[]
  // the Pods window: filteredResources is already the server's page; total and the page come from the server
  serverPage?: { total: number; page: number; setPage: (page: number) => void }
  // the Namespaces window: each namespace's pods, Services and Deployments (a count it has not got shows -)
  namespaceCounts?: Record<string, NamespaceCounts>
}

export function ResourceModal({
  selectedResourceType,
  onClose,
  selectedStat,
  isLoading,
  listError,
  resourceCount,
  searchQuery,
  setSearchQuery,
  filteredResources,
  serverPage,
  namespaceCounts,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const empty = tr('common.empty', '-')
  const none = tr('common.none', 'None')
  const { open: openDetail } = useResourceDetail()
  const [localPage, setLocalPage] = useState(1)
  const page = serverPage ? serverPage.page : localPage
  const setPage = serverPage ? serverPage.setPage : setLocalPage
  const listTotal = serverPage ? serverPage.total : filteredResources.length
  const totalPages = Math.max(1, Math.ceil(listTotal / ITEMS_PER_PAGE))
  useEffect(() => setLocalPage(1), [selectedResourceType, searchQuery])
  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages, setPage])
  const pageItems = serverPage ? filteredResources : filteredResources.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE)
  const failure = !isLoading && listError ? classifyReadFailure(listError) : null

  useAIContext(selectedResourceType && !isLoading ? (failure ? {
    source: 'ResourceModal',
    summary: `${selectedStat?.name ?? selectedResourceType} list — ${failure.refused ? 'no permission to view' : 'could not load'}: ${failure.reason}`,
    data: { kind: KIND_BY_TYPE[selectedResourceType], ...failureFields('', listError) },
  } : {
    source: 'ResourceModal',
    summary: `${selectedStat?.name ?? selectedResourceType} list — ${resourceCount}${searchQuery ? ` (search "${searchQuery}")` : ''}`,
    data: {
      visible_items: filteredResources.slice(0, 30).map((r) => {
        const kind = KIND_BY_TYPE[selectedResourceType]
        const fields = selectedResourceType === 'pods' ? podWindowAIFields(r) : { status: r.status ?? r.phase }
        return { kind, name: r.name, namespace: r.namespace, ...fields, _link: buildResourceLink(kind, r.namespace, r.name) }
      }),
    },
  }) : null, [selectedResourceType, isLoading, listError, selectedStat?.name, resourceCount, searchQuery, filteredResources])

  if (!selectedResourceType) return null

  const Icon = selectedStat?.icon || Box
  const failureLine = failure
    ? failure.refused
      ? tr('common.forbiddenEmpty', 'You do not have permission to view {{resource}} in this cluster.', { resource: KIND_BY_TYPE[selectedResourceType] })
      : tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failure.reason })
    : null

  return (
    <ModalOverlay onClose={onClose}>
      <div
        className="bg-slate-800 rounded-xl border border-hairline shadow-xl max-w-4xl w-full h-[80vh] overflow-hidden flex flex-col [&_h3]:break-all"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 모달 헤더 */}
        <div className="p-5 border-b border-hairline shrink-0">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              {selectedStat && (
                <div className={`p-2 rounded-lg ${selectedStat.bgColor || 'bg-slate-700'}`}>
                  <Icon className={`w-5 h-5 ${selectedStat.color || 'text-ink'}`} />
                </div>
              )}
              <div>
                <h2 className="text-lg font-semibold text-ink">
                  {selectedStat?.name || selectedResourceType}
                </h2>
                {!failure && (
                  <p className="text-sm text-slate-400" data-testid="resource-modal-total">
                    {isLoading
                      ? tr('dashboard.resourceModal.loading', 'Loading...')
                      : listTotal !== resourceCount
                        // a search or a chart bar narrows the list: how many it keeps of how many there are
                        ? tr('dashboard.resourceModal.totalFiltered', '{{shown}} of {{count}}', { shown: listTotal, count: resourceCount })
                        : tr('dashboard.resourceModal.total', 'Total {{count}}', { count: resourceCount })}
                  </p>
                )}
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-2 hover:bg-slate-700 rounded-lg transition-colors hit-area-40"
              aria-label={tr('common.close', 'Close')}
            >
              <X className="w-5 h-5 text-slate-400" />
            </button>
          </div>
          {/* 검색창 - 헤더 내부 */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder={tr('dashboard.resourceModal.searchPlaceholder', 'Search...')}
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

        {/* 모달 내용 */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[300px]">
              <RefreshCw className="w-8 h-8 text-primary-400 animate-spin mb-4" />
              <p className="text-slate-400">{tr('dashboard.loading', 'Loading data...')}</p>
            </div>
          ) : failure ? (
            <div className="text-center py-12">
              <p role="alert" className="text-red-400 break-words" data-testid={failure.refused ? 'resource-modal-refused' : 'resource-modal-read-failed'}>
                {failureLine}
              </p>
            </div>
          ) : (
            <>
              {selectedResourceType === 'namespaces' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((ns) => (
                      <div
                        key={ns.name}
                        {...openOnPress(() => openDetail({ kind: 'Namespace', name: ns.name }), { button: true })}
                        className="p-3 border-b border-hairline hover:bg-slate-700/50 transition-colors cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-ink">{ns.name}</h3>
                            <p className="text-sm text-slate-400 mt-1" data-testid="resource-modal-namespace-counts">
                              {tr('dashboard.resourceModal.namespaceSummary', 'Pods: {{pods}} | Services: {{services}} | Deployments: {{deployments}}', {
                                pods: namespaceCounts?.[ns.name]?.pods ?? '-',
                                services: namespaceCounts?.[ns.name]?.services ?? '-',
                                deployments: namespaceCounts?.[ns.name]?.deployments ?? '-',
                              })}
                            </p>
                          </div>
                          <span className={`badge ${ns.status === 'Active' ? 'badge-success' : 'badge-warning'
                            }`}>
                            {ns.status}
                          </span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center py-12">
                      <p className="text-slate-400">
                        {searchQuery
                          ? tr('common.noSearchResults', 'No results found.')
                          : tr('dashboard.resourceModal.noNamespaces', 'No namespaces')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selectedResourceType === 'pods' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((pod) => {
                      const shown = podWindowBadge(pod, tr)
                      const notReadyHint = shown.notReady ? tr('pods.table.notReadyHint', 'Not ready ({{ready}})', { ready: pod.ready }) : ''
                      return (
                        <div
                          key={`${pod.namespace}-${pod.name}`}
                          {...openOnPress(() => openDetail({ kind: 'Pod', name: pod.name, namespace: pod.namespace }), { button: true })}
                          className="p-3 border-b border-hairline hover:bg-slate-700/50 transition-colors cursor-pointer break-words"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0 flex-1 flex items-center gap-3">
                              {shown.level === 'ok' ? (
                                <CheckCircle className="w-5 h-5 text-green-400" />
                              ) : shown.level === 'error' ? (
                                <XCircle className="w-5 h-5 text-red-400" />
                              ) : (
                                <AlertCircle className="w-5 h-5 text-yellow-400" />
                              )}
                              <div className="min-w-0">
                                <h3 className="font-medium text-ink">{pod.name}</h3>
                                <p className="text-sm text-slate-400">{pod.namespace}</p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <span
                                className={`badge ${shown.badge}`}
                                title={[notReadyHint, shown.title].filter(Boolean).join(' · ') || undefined}
                                data-testid="resource-modal-pod-status"
                              >
                                {shown.text}
                              </span>
                              {pod.node_name && (
                                <span className="text-xs text-slate-400">{pod.node_name}</span>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })
                  ) : (
                    <div className="text-center py-12">
                      <p className="text-slate-400">
                        {searchQuery
                          ? tr('common.noSearchResults', 'No results found.')
                          : tr('dashboard.resourceModal.noPods', 'No pods')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selectedResourceType === 'services' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((svc) => (
                      <div
                        key={`${svc.namespace}-${svc.name}`}
                        {...openOnPress(() => openDetail({ kind: 'Service', name: svc.name, namespace: svc.namespace }), { button: true })}
                        className="p-3 border-b border-hairline hover:bg-slate-700/50 transition-colors cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-ink">{svc.name}</h3>
                            <p className="text-sm text-slate-400 mt-1">
                              {svc.namespace} | {tr('dashboard.resourceModal.typeLabel', 'Type')}: {svc.type} | {tr('dashboard.resourceModal.clusterIpLabel', 'Cluster IP')}: {svc.cluster_ip || none}
                            </p>
                          </div>
                          <span className="badge badge-info">{svc.type}</span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center py-12">
                      <p className="text-slate-400">
                        {searchQuery
                          ? tr('common.noSearchResults', 'No results found.')
                          : tr('dashboard.resourceModal.noServices', 'No services')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selectedResourceType === 'deployments' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((deploy) => (
                      <div
                        key={`${deploy.namespace}-${deploy.name}`}
                        {...openOnPress(() => openDetail({ kind: 'Deployment', name: deploy.name, namespace: deploy.namespace }), { button: true })}
                        className="p-3 border-b border-hairline hover:bg-slate-700/50 transition-colors cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-ink">{deploy.name}</h3>
                            <p className="text-sm text-slate-400 mt-1">
                              {deploy.namespace} | {tr('dashboard.resourceModal.replicasLabel', 'Replicas')}: {deploy.ready_replicas}/{deploy.replicas}
                            </p>
                          </div>
                          <span className={`badge ${deploy.ready_replicas === deploy.replicas ? 'badge-success' : 'badge-warning'
                            }`}>
                            {deploy.status}
                          </span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center py-12">
                      <p className="text-slate-400">
                        {searchQuery
                          ? tr('common.noSearchResults', 'No results found.')
                          : tr('dashboard.resourceModal.noDeployments', 'No deployments')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selectedResourceType === 'pvcs' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((pvc) => (
                      <div
                        key={`${pvc.namespace}-${pvc.name}`}
                        {...openOnPress(() => openDetail({ kind: 'PersistentVolumeClaim', name: pvc.name, namespace: pvc.namespace }), { button: true })}
                        className="p-3 border-b border-hairline hover:bg-slate-700/50 transition-colors cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-ink">{pvc.name}</h3>
                            <p className="text-sm text-slate-400 mt-1">
                              {pvc.namespace} | {pvc.capacity || empty} | {pvc.storage_class || empty}
                            </p>
                          </div>
                          <span className={`badge ${pvc.status === 'Bound' ? 'badge-success' : 'badge-warning'
                            }`}>
                            {pvc.status}
                          </span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center py-12">
                      <p className="text-slate-400">
                        {searchQuery
                          ? tr('common.noSearchResults', 'No results found.')
                          : tr('dashboard.resourceModal.noPVCs', 'No PVCs')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selectedResourceType === 'nodes' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((node) => (
                      <div
                        key={node.name}
                        {...openOnPress(() => openDetail({ kind: 'Node', name: node.name }), { button: true })}
                        className="p-3 border-b border-hairline hover:bg-slate-700/50 transition-colors cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-ink">{node.name}</h3>
                            <p className="text-sm text-slate-400 mt-1">
                              {tr('dashboard.resourceModal.versionLabel', 'Version')}: {node.version || empty} |
                              {tr('dashboard.resourceModal.internalIpLabel', 'Internal IP')}: {node.internal_ip || empty}
                              {node.roles && node.roles.length > 0 && ` | ${tr('dashboard.resourceModal.rolesLabel', 'Roles')}: ${node.roles.join(', ')}`}
                            </p>
                          </div>
                          <div className="flex flex-wrap justify-end gap-1" data-testid="resource-modal-node-status">
                            {nodeStatusParts(node.status).map((part) => (
                              <span key={part} className={`badge ${nodeStatusBadge(part)}`}>{part}</span>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center py-12">
                      <p className="text-slate-400">
                        {searchQuery
                          ? tr('common.noSearchResults', 'No results found.')
                          : tr('dashboard.resourceModal.noNodes', 'No nodes')}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        {!isLoading && !failure && (
          <ListPager
            currentPage={page}
            totalPages={totalPages}
            total={listTotal}
            rowsPerPage={ITEMS_PER_PAGE}
            onPageChange={setPage}
            showPageSize={false}
            testId="resource-modal-pager"
          />
        )}
      </div>
    </ModalOverlay>
  )
}
