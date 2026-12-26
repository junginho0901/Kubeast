// Resource list modal — opened when a stat card on the Dashboard is
// clicked (Namespaces / Pods / Services / Deployments / PVCs / Nodes).
// Each branch renders a different list shape; the parent prepares the
// filtered list for the current resource type and passes it as
// `filteredResources`, shown 50 a page.

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Box, CheckCircle, XCircle } from '@/components/ui/icons'
import { Badge } from '@/components/ui/Badge'
import { ListItem } from '@/components/ui/ListItem'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'
import { SearchInput } from '@/components/ui/SearchInput'

import { ListPager } from '@/components/ui/TablePagination'
import { Dialog } from '@/components/ui/Dialog'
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
    // the window's subtitle: how many the search or a chart bar keeps, of how many there are
    summary: `${selectedStat?.name ?? selectedResourceType} list: ${listTotal}${listTotal !== resourceCount ? ` of ${resourceCount}` : ''}${searchQuery ? ` (search "${searchQuery}")` : ''}`,
    data: {
      visible_items: filteredResources.slice(0, 30).map((r) => {
        const kind = KIND_BY_TYPE[selectedResourceType]
        const fields = selectedResourceType === 'pods' ? podWindowAIFields(r) : { status: r.status ?? r.phase }
        return { kind, name: r.name, namespace: r.namespace, ...fields, _link: buildResourceLink(kind, r.namespace, r.name) }
      }),
    },
  }) : null, [selectedResourceType, isLoading, listError, selectedStat?.name, resourceCount, listTotal, searchQuery, filteredResources])

  if (!selectedResourceType) return null

  const Icon = selectedStat?.icon || Box
  const failureLine = failure
    ? failure.refused
      ? tr('common.forbiddenEmpty', 'You do not have permission to view {{resource}} in this cluster.', { resource: KIND_BY_TYPE[selectedResourceType] })
      : tr('common.readFailed', 'Could not read the list: {{reason}}', { reason: failure.reason })
    : null

  return (
    <Dialog
      size="lg"
      fill={80}
      keepChat
      footer={null}
      onClose={onClose}
      title={selectedStat?.name || selectedResourceType}
      subtitle={!failure && (
        <span data-testid="resource-modal-total">
          {isLoading
            ? tr('dashboard.resourceModal.loading', 'Loading…')
            : listTotal !== resourceCount
              // a search or a chart bar narrows the list: how many it keeps of how many there are
              ? tr('dashboard.resourceModal.totalFiltered', '{{shown}} of {{count}}', { shown: listTotal, count: resourceCount })
              : tr('dashboard.resourceModal.total', 'Total {{count}}', { count: resourceCount })}
        </span>
      )}
      icon={selectedStat && (
        <div className={`p-2 rounded-lg ${selectedStat.bgColor || 'bg-bg-neutral-weak'}`}>
          <Icon className={`w-5 h-5 ${selectedStat.color || 'text-fg-neutral'}`} />
        </div>
      )}
    >
      <div className="-mx-6 -mb-6 flex min-h-0 flex-1 flex-col [&_h3]:break-all">
        <div className="px-6 pb-5 border-b border-stroke-neutral-muted shrink-0">
          {/* 검색창 - 헤더 내부 */}
          <SearchInput
            value={searchQuery}
            onValueChange={setSearchQuery}
            aria-label={tr('dashboard.resourceModal.searchPlaceholder', 'Search…')}
            placeholder={tr('dashboard.resourceModal.searchPlaceholder', 'Search…')}
            className="w-full"
          />
        </div>

        {/* 모달 내용 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
          {isLoading ? (
            <LoadingSection label={tr('dashboard.loading', 'Loading data…')} className="h-full min-h-[300px] justify-center" />
          ) : failure ? (
            // the line is the alert, so the section itself is none
            <ResultSection size="small"
              className="py-12"
              title={
                <span role="alert" className="text-fg-critical break-words" data-testid={failure.refused ? 'resource-modal-refused' : 'resource-modal-read-failed'}>
                  {failureLine}
                </span>
              }
            />
          ) : (
            <>
              {selectedResourceType === 'namespaces' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((ns) => (
                      <ListItem
                        key={ns.name}
                        {...openOnPress(() => openDetail({ kind: 'Namespace', name: ns.name }), { button: true })}
                        className="border-b border-stroke-neutral-muted cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-fg-neutral">{ns.name}</h3>
                            <p className="text-sm text-fg-neutral-muted mt-1" data-testid="resource-modal-namespace-counts">
                              {tr('dashboard.resourceModal.namespaceSummary', 'Pods: {{pods}} | Services: {{services}} | Deployments: {{deployments}}', {
                                pods: namespaceCounts?.[ns.name]?.pods ?? '-',
                                services: namespaceCounts?.[ns.name]?.services ?? '-',
                                deployments: namespaceCounts?.[ns.name]?.deployments ?? '-',
                              })}
                            </p>
                          </div>
                          <Badge tone={ns.status === 'Active' ? 'positive' : 'warning'}>{ns.status}</Badge>
                        </div>
                      </ListItem>
                    ))
                  ) : (
                    <ResultSection size="small"
                      className="py-12"
                      title={searchQuery ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.resourceModal.noNamespaces', 'No namespaces.')}
                    />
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
                        <ListItem
                          key={`${pod.namespace}-${pod.name}`}
                          {...openOnPress(() => openDetail({ kind: 'Pod', name: pod.name, namespace: pod.namespace }), { button: true })}
                          className="border-b border-stroke-neutral-muted cursor-pointer break-words"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0 flex-1 flex items-center gap-3">
                              {shown.level === 'ok' ? (
                                <CheckCircle className="w-5 h-5 text-fg-positive" />
                              ) : shown.level === 'error' ? (
                                <XCircle className="w-5 h-5 text-fg-critical" />
                              ) : (
                                <AlertCircle className="w-5 h-5 text-fg-warning" />
                              )}
                              <div className="min-w-0">
                                <h3 className="font-medium text-fg-neutral">{pod.name}</h3>
                                <p className="text-sm text-fg-neutral-muted">{pod.namespace}</p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <Badge
                                tone={shown.badge}
                                title={[notReadyHint, shown.title].filter(Boolean).join(' · ') || undefined}
                                data-testid="resource-modal-pod-status"
                              >
                                {shown.text}
                              </Badge>
                              {pod.node_name && (
                                <span className="text-xs text-fg-neutral-muted">{pod.node_name}</span>
                              )}
                            </div>
                          </div>
                        </ListItem>
                      )
                    })
                  ) : (
                    <ResultSection size="small"
                      className="py-12"
                      title={searchQuery ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.resourceModal.noPods', 'No pods.')}
                    />
                  )}
                </div>
              )}

              {selectedResourceType === 'services' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((svc) => (
                      <ListItem
                        key={`${svc.namespace}-${svc.name}`}
                        {...openOnPress(() => openDetail({ kind: 'Service', name: svc.name, namespace: svc.namespace }), { button: true })}
                        className="border-b border-stroke-neutral-muted cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-fg-neutral">{svc.name}</h3>
                            <p className="text-sm text-fg-neutral-muted mt-1">
                              {svc.namespace} | {tr('dashboard.resourceModal.typeLabel', 'Type')}: {svc.type} | {tr('dashboard.resourceModal.clusterIpLabel', 'Cluster IP')}: {svc.cluster_ip || none}
                            </p>
                          </div>
                          <Badge tone="informative">{svc.type}</Badge>
                        </div>
                      </ListItem>
                    ))
                  ) : (
                    <ResultSection size="small"
                      className="py-12"
                      title={searchQuery ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.resourceModal.noServices', 'No services.')}
                    />
                  )}
                </div>
              )}

              {selectedResourceType === 'deployments' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((deploy) => (
                      <ListItem
                        key={`${deploy.namespace}-${deploy.name}`}
                        {...openOnPress(() => openDetail({ kind: 'Deployment', name: deploy.name, namespace: deploy.namespace }), { button: true })}
                        className="border-b border-stroke-neutral-muted cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-fg-neutral">{deploy.name}</h3>
                            <p className="text-sm text-fg-neutral-muted mt-1">
                              {deploy.namespace} | {tr('dashboard.resourceModal.replicasLabel', 'Replicas')}: {deploy.ready_replicas}/{deploy.replicas}
                            </p>
                          </div>
                          <Badge tone={deploy.ready_replicas === deploy.replicas ? 'positive' : 'warning'}>{deploy.status}</Badge>
                        </div>
                      </ListItem>
                    ))
                  ) : (
                    <ResultSection size="small"
                      className="py-12"
                      title={searchQuery ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.resourceModal.noDeployments', 'No deployments.')}
                    />
                  )}
                </div>
              )}

              {selectedResourceType === 'pvcs' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((pvc) => (
                      <ListItem
                        key={`${pvc.namespace}-${pvc.name}`}
                        {...openOnPress(() => openDetail({ kind: 'PersistentVolumeClaim', name: pvc.name, namespace: pvc.namespace }), { button: true })}
                        className="border-b border-stroke-neutral-muted cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-fg-neutral">{pvc.name}</h3>
                            <p className="text-sm text-fg-neutral-muted mt-1">
                              {pvc.namespace} | {pvc.capacity || empty} | {pvc.storage_class || empty}
                            </p>
                          </div>
                          <Badge tone={pvc.status === 'Bound' ? 'positive' : 'warning'}>{pvc.status}</Badge>
                        </div>
                      </ListItem>
                    ))
                  ) : (
                    <ResultSection size="small"
                      className="py-12"
                      title={searchQuery ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.resourceModal.noPVCs', 'No PVCs.')}
                    />
                  )}
                </div>
              )}

              {selectedResourceType === 'nodes' && (
                <div className="space-y-2">
                  {filteredResources.length > 0 ? (
                    pageItems.map((node) => (
                      <ListItem
                        key={node.name}
                        {...openOnPress(() => openDetail({ kind: 'Node', name: node.name }), { button: true })}
                        className="border-b border-stroke-neutral-muted cursor-pointer break-words"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <h3 className="font-medium text-fg-neutral">{node.name}</h3>
                            <p className="text-sm text-fg-neutral-muted mt-1">
                              {tr('dashboard.resourceModal.versionLabel', 'Version')}: {node.version || empty} |
                              {tr('dashboard.resourceModal.internalIpLabel', 'Internal IP')}: {node.internal_ip || empty}
                              {node.roles && node.roles.length > 0 && ` | ${tr('dashboard.resourceModal.rolesLabel', 'Roles')}: ${node.roles.join(', ')}`}
                            </p>
                          </div>
                          <div className="flex flex-wrap justify-end gap-1" data-testid="resource-modal-node-status">
                            {nodeStatusParts(node.status).map((part) => (
                              <Badge key={part} tone={nodeStatusBadge(part)}>{part}</Badge>
                            ))}
                          </div>
                        </div>
                      </ListItem>
                    ))
                  ) : (
                    <ResultSection size="small"
                      className="py-12"
                      title={searchQuery ? tr('common.noSearchResults', 'No results found.') : tr('dashboard.resourceModal.noNodes', 'No nodes.')}
                    />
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
    </Dialog>
  )
}
