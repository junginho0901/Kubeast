import { useEffect } from 'react'
import { useClusterView } from '../ClusterViewContext'
import { useDismiss } from '@/hooks/useDismiss'
import { scrollMovesButton } from '@/components/resource-detail/workload-actions/workloadActions'

// ClusterView 의 5 useEffect 묶음:
// 1) ESC → 메뉴 → delete 모달 → detail 모달 순서로 close
// 2) context-menu 가 떠 있을 때 resize/scroll 발생하면 close
// 3) namespace dropdown 외부 클릭 close
// 4) exec container/shell dropdown 외부 클릭 close
// (deletingPods 재조정은 노드 상자마다 — PodNodeGrid NodeBox: 그 노드 목록에서 사라진 pod 의 키 제거)

export function useClusterEffects() {
  const {
    podContextMenu, setPodContextMenu,
    deleteTargetPod, closeDeleteModal,
    selectedPod, closeDetailModal,
    isNamespaceDropdownOpen, setIsNamespaceDropdownOpen,
    namespaceDropdownRef,
    isExecContainerDropdownOpen, setIsExecContainerDropdownOpen,
    isExecShellDropdownOpen, setIsExecShellDropdownOpen,
    execContainerDropdownRef, execShellDropdownRef,
  } = useClusterView()

  // 1) ESC 키 — 메뉴 → 삭제 모달 → 상세 모달 순으로 닫는다.
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (podContextMenu) setPodContextMenu(null)
      else if (deleteTargetPod) closeDeleteModal()
      else if (selectedPod) closeDetailModal()
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [selectedPod, podContextMenu, deleteTargetPod, setPodContextMenu, closeDeleteModal, closeDetailModal])

  // 2) the menu sits where it was opened, so a resize closes it, and a scroll that moves the pod card it opened on (the page
  // or a box holding the card), not one elsewhere (the sidebar keeping its entry in view); with no card, any scroll
  useEffect(() => {
    if (!podContextMenu) return
    const anchor = podContextMenu.anchor ?? null
    const handleClose = () => setPodContextMenu(null)
    const handleScroll = (e: Event) => {
      if (!anchor || scrollMovesButton(e.target, anchor)) setPodContextMenu(null)
    }
    window.addEventListener('resize', handleClose)
    window.addEventListener('scroll', handleScroll, true)
    return () => {
      window.removeEventListener('resize', handleClose)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [podContextMenu, setPodContextMenu])

  // 3) namespace dropdown 외부 클릭 close
  useDismiss(isNamespaceDropdownOpen, namespaceDropdownRef, setIsNamespaceDropdownOpen)

  // 4) exec container/shell dropdown 외부 클릭 close
  useDismiss(isExecContainerDropdownOpen, execContainerDropdownRef, setIsExecContainerDropdownOpen)
  useDismiss(isExecShellDropdownOpen, execShellDropdownRef, setIsExecShellDropdownOpen)
}
