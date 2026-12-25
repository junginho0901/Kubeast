import { useCallback, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { createdSecondsOf, pdbBlockOf, podReplacedOf, refusalOf, removePod, type PdbBlock, type PodRemovalMode } from '@/components/resource-detail/podRemoval'
import { getCurrentClusterID } from '@/services/clusterRef'
import { announceDeleted } from '@/services/createdNoticeStore'
import { failureText } from '@/utils/failureText'
import { useClusterView } from '../ClusterViewContext'

// Pod 삭제 (Delete / Evict / Force delete) — UI 상태 (deletingPods Set) 와 함께 처리.
// 성공: 모달 close + (현재 detail 가 같은 Pod 이면) detail 도 close + 파드 목록 다시 읽기.
// 실패: Set 에서 키 제거 + error 메시지 표시. PDB 가 막으면 창에 이유를 두고(pdb) 삭제로 넘어가지 않는다.
// 권한이 없어 거절된 Evict 는 그 선택지만 막는다(evictRefusal).

export function usePodDelete() {
  const {
    deleteTargetPod,
    isDeletingPod,
    setIsDeletingPod,
    setDeleteError,
    setDeletingPods,
    selectedPod,
    closeDetailModal,
    closeDeleteModal,
  } = useClusterView()
  const queryClient = useQueryClient()
  const { t } = useTranslation()
  const [pdb, setPdb] = useState<PdbBlock | null>(null)
  const [evictRefusal, setEvictRefusal] = useState<string | null>(null)
  // what the cluster answered belongs to one pod: another window starts without it
  const targetKey = deleteTargetPod ? `${deleteTargetPod.namespace}/${deleteTargetPod.name}` : ''
  useEffect(() => {
    setPdb(null)
    setEvictRefusal(null)
  }, [targetKey])

  const handleDeletePod = useCallback(async (mode: PodRemovalMode = 'delete') => {
    if (!deleteTargetPod || isDeletingPod) return
    setIsDeletingPod(true)
    setDeleteError(null)
    setPdb(null)
    const target = deleteTargetPod
    const podKey = `${target.namespace}/${target.name}`
    setDeletingPods((prev) => new Set(prev).add(podKey))
    const cluster = getCurrentClusterID()
    try {
      await removePod(mode, target.namespace, target.name, createdSecondsOf((target as { created_at?: string }).created_at))
      if (selectedPod?.name === target.name && selectedPod?.namespace === target.namespace) {
        closeDetailModal()
      }
      closeDeleteModal()
      // an answer that comes after another cluster was selected says nothing on that cluster's page
      if (getCurrentClusterID() === cluster) announceDeleted(window.location.pathname, { kind: 'Pod', name: target.name, namespace: target.namespace })
      void queryClient.invalidateQueries({ queryKey: ['workloads', 'pods'] })
      void queryClient.invalidateQueries({ queryKey: ['workloads', 'pods-page'] })
    } catch (error) {
      setDeletingPods((prev) => {
        const next = new Set(prev)
        next.delete(podKey)
        return next
      })
      const blocked = mode === 'evict' ? pdbBlockOf(error) : null
      const refused = mode === 'evict' ? refusalOf(error) : null
      if (blocked) setPdb(blocked)
      else if (refused !== null) setEvictRefusal(refused)
      else if (podReplacedOf(error)) setDeleteError(t('podDelete.replaced', 'This is not the pod you were looking at: another pod now has this name. Nothing was removed.'))
      else setDeleteError(failureText(error))
    } finally {
      setIsDeletingPod(false)
    }
  }, [deleteTargetPod, isDeletingPod, selectedPod, setIsDeletingPod, setDeleteError, setDeletingPods, closeDetailModal, closeDeleteModal, queryClient, t])

  return { handleDeletePod, pdb, evictRefusal }
}
