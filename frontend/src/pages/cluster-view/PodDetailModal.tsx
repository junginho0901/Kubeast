import { useMemo } from 'react'
import { Box } from '@/components/ui/icons'
import { Dialog } from '@/components/ui/Dialog'
import { useAIContext } from '@/hooks/useAIContext'
import { PodDetailTabs } from './PodDetailTabs'
import { PodDetailTabBody } from './PodDetailTabBody'
import { useClusterView } from './ClusterViewContext'
import { podWindowLayer } from './podWindowLayer'
import type { PodReadShown } from './podDetailRead'

// Pod 상세 모달 — 헤더 / 탭 바 / 탭 본문 3 영역.
// selectedPod 가 없으면 mount 안 함.

interface Props {
  /** the pod's terminal would open (useCanExecPod): the Exec tab shows */
  canExec: boolean
  manifest: string | undefined
  manifestError?: unknown
  describeData: any
  describeError?: unknown
  /** the pod's own read of a window opened from a box's row (podDetailRead) */
  podRead?: PodReadShown
}

export function PodDetailModal({ canExec, manifest, manifestError, describeData, describeError, podRead = 'none' }: Props) {
  const { selectedPod, closeDetailModal, activeTab } = useClusterView()

  const reading = podRead === 'reading'
  const layer = useMemo(
    () => (selectedPod ? podWindowLayer(selectedPod, activeTab, { describe: describeData, manifest, reading }) : null),
    [selectedPod, activeTab, describeData, manifest, reading],
  )
  useAIContext(layer, [layer])

  if (!selectedPod) return null

  return (
    <Dialog
      size="xwide"
      fill={90}
      keepChat
      onClose={closeDetailModal}
      icon={<Box className="w-5 h-5 text-fg-neutral-muted shrink-0" />}
      title={selectedPod.name}
      subtitle={selectedPod.namespace}
      footer={null}
    >
      <PodDetailTabs canExec={canExec} />
      <PodDetailTabBody manifest={manifest} manifestError={manifestError} describeData={describeData} describeError={describeError} podRead={podRead} />
    </Dialog>
  )
}
