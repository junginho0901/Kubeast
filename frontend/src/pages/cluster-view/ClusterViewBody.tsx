import { useEffect, useState } from 'react'
import { isForbiddenError } from '@/services/api'
import { usePermission } from '@/hooks/usePermission'
import { useCanExecPod } from '@/hooks/useCanCreate'
import { useClusterView } from './ClusterViewContext'
import { useClusterPodsQuery } from './hooks/useClusterPodsQuery'
import { usePodDetailQueries } from './hooks/usePodDetailQueries'
import { clusterViewReadText, useClusterAIContext } from './hooks/useClusterAIContext'
import { useClusterDerived } from './hooks/useClusterDerived'
import { useClusterEffects } from './hooks/useClusterEffects'
import { usePodDelete } from './hooks/usePodDelete'
import { ClusterViewHeader } from './ClusterViewHeader'
import { PodNodeGrid } from './PodNodeGrid'
import { PodContextMenu } from './PodContextMenu'
import { PodDetailModal } from './PodDetailModal'
import { PodDeleteModal } from './PodDeleteModal'
import { RefreshFailure } from '@/components/RefreshFailure'
import { openPodWindow, podReadState, usePodDetailRead } from './podDetailRead'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/LinkButton'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { ResultSection } from '@/components/ui/ResultSection'

// ClusterView 본체 — ClusterViewProvider 안에서만 mount. 모든 hook 을 순서대로
// 호출하고 sub-component 들 render. 모든 hook 은 early-return 보다 먼저 호출.

export function ClusterViewBody() {
  const {
    tr,
    selectedNamespace,
    searchQuery,
    selectedPod,
    showManifest, showDescribe,
    podContextMenu,
    deleteTargetPod, deleteError, isDeletingPod,
    setSelectedPod, setExecContainer, setSelectedContainer, setContainerSearchQuery,
    activeTab, selectedContainer, execContainer,
    selectTab,
    closeContextMenu, openDeleteModal, closeDeleteModal,
  } = useClusterView()

  const { has } = usePermission()
  // the Exec tab and the box menu's Exec ask what the Pods drawer asks, each for its own pod
  const canExec = useCanExecPod(selectedPod?.namespace, selectedPod?.name)
  const canExecMenuPod = useCanExecPod(podContextMenu?.pod.namespace, podContextMenu?.pod.name)
  const canDeletePod = has('resource.pod.delete')

  // The search goes to the server after a pause (it counts every pod; the page holds only those on screen).
  const [search, setSearch] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setSearch(searchQuery.trim()), 250)
    return () => clearTimeout(id)
  }, [searchQuery])

  // Data queries
  const { namespaces, summary, nodes, isLoading, summaryReadError, nodesReadError, retry, readAgainFailed } = useClusterPodsQuery({ selectedNamespace, search })
  const { manifest, manifestError, describeData, describeError, podRead } = usePodDetailQueries({ selectedPod, showManifest, showDescribe })
  // a window opened from a box's row reads the pod before it shows its containers
  usePodDetailRead({ selectedPod, read: podRead, choice: { activeTab, selectedContainer, execContainer }, setSelectedPod, setSelectedContainer, setExecContainer })

  // AI floating widget snapshot
  useClusterAIContext({ nodes, summary, selectedNamespace, search, readError: summaryReadError, nodesError: nodesReadError, say: tr })

  // Derived: the node boxes and map cells in order
  const entries = useClusterDerived({ summary, nodes, search })

  // 4 useEffects (ESC, context-menu auto-close, outside-click 2개)
  useClusterEffects()

  // Delete handler
  const { handleDeletePod, pdb, evictRefusal } = usePodDelete()

  return (
    <div className="space-y-6">
      <ClusterViewHeader namespaces={namespaces} />

      {isLoading ? (
        <LoadingSection className="min-h-[300px]" label={tr('clusterView.loading', 'Loading data…')} />
      ) : summaryReadError ? (
        <Card padding="none">
          <ResultSection size="small"
            tone="critical"
            data-testid={isForbiddenError(summaryReadError) ? 'cluster-view-forbidden' : 'cluster-view-read-error'}
            title={clusterViewReadText(summaryReadError, tr)}
            action={!isForbiddenError(summaryReadError) && (
              <ActionButton data-testid="cluster-view-read-retry" onClick={() => retry?.()}>
                {tr('common.retry', 'Retry')}
              </ActionButton>
            )}
          />
        </Card>
      ) : (
        <>
        <RefreshFailure failure={readAgainFailed ?? null} />
        {nodesReadError ? (
          <p className="text-sm text-fg-critical-contrast break-words" role="alert" data-testid={isForbiddenError(nodesReadError) ? 'cluster-view-nodes-forbidden' : 'cluster-view-nodes-failed'}>
            {clusterViewReadText(nodesReadError, tr, '/cluster/nodes')}
            {!isForbiddenError(nodesReadError) && (
              <LinkButton className="ml-3" data-testid="cluster-view-nodes-retry" onClick={() => retry?.()}>
                {tr('common.retry', 'Retry')}
              </LinkButton>
            )}
          </p>
        ) : null}
        <PodNodeGrid
          entries={entries}
          matched={summary?.total ?? 0}
          all={summary?.all ?? 0}
          isLoading={isLoading}
          canDeletePod={canDeletePod}
          nodeList={nodes}
        />
        </>
      )}

      <PodContextMenu
        menu={podContextMenu}
        canExec={canExecMenuPod}
        onClose={closeContextMenu}
        onExec={(pod) => openPodWindow(pod, 'exec', { setSelectedPod, setSelectedContainer, setContainerSearchQuery, setExecContainer, selectTab })}
        onDelete={openDeleteModal}
      />

      <PodDetailModal canExec={canExec} manifest={manifest} manifestError={manifestError} describeData={describeData} describeError={describeError} podRead={podReadState(selectedPod, podRead)} />

      <PodDeleteModal
        pod={deleteTargetPod}
        error={deleteError}
        isDeleting={isDeletingPod}
        pdb={pdb ?? null}
        evictRefusal={evictRefusal ?? null}
        onClose={closeDeleteModal}
        onConfirm={handleDeletePod}
      />
    </div>
  )
}
