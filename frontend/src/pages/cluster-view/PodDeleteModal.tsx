// Pod 삭제 confirm 모달. ClusterView.tsx 에서 추출 (Phase 3.1.a).
//
// 방식(Delete / Evict / Force delete)은 이 컴포넌트가 고르고(PodDeleteChoice, 드로어와 같은 부품), 부모는 콜백
// (onClose / onConfirm(mode))으로 실행만 맡는다. Force delete 는 Terminating 에 멈춘 파드에만 나온다.

import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import { Dialog } from '@/components/ui/Dialog'
import CurrentClusterMark from '@/components/CurrentClusterMark'
import { TypeToConfirm, WarningBox } from '@/components/ui/AlertDialog'
import { PodDeleteChoice } from '@/components/resource-detail/PodDeleteChoice'
import { allowedMode, createdSecondsOf, graceIsOver, hasNoController, isTerminating, removalShut, seenState, type PdbBlock, type PodRemovalMode } from '@/components/resource-detail/podRemoval'
import { systemObject } from '@/components/resource-detail/systemObject'
import { useAIContext } from '@/hooks/useAIContext'
import { api, type NodeBoxRow } from '@/services/api'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'

interface Props {
  pod: NodeBoxRow | null
  error: string | null
  isDeleting: boolean
  /** a PodDisruptionBudget refused the eviction now */
  pdb: PdbBlock | null
  /** the cluster's words when it refused the caller an eviction */
  evictRefusal: string | null
  onClose: () => void
  onConfirm: (mode: PodRemovalMode) => void
}

type PodObject = { metadata?: { ownerReferences?: Array<{ controller?: boolean | null }>; deletionTimestamp?: string } }

export function PodDeleteModal({ pod, error, isDeleting, pdb, evictRefusal, onClose, onConfirm }: Props) {
  const { t } = useTranslation()
  // the typed name and the chosen way belong to one pod: opening another starts empty
  const [typedFor, setTypedFor] = useState({ pod: '', value: '' })
  const [chosenFor, setChosenFor] = useState<{ pod: string; mode: PodRemovalMode }>({ pod: '', mode: 'delete' })
  // as the shared confirm window: it opens on Cancel and its question describes it
  const questionId = useId()
  // One read when the window opens: whether a controller owns the pod. The row of the node box has no owners.
  const rowOwners = pod && 'owner_references' in pod ? pod.owner_references : undefined
  const objectRead = useQuery({
    queryKey: ['pod-delete-object', pod?.namespace, pod?.name],
    queryFn: () => api.getResourceJson('pods', pod!.name, pod!.namespace) as Promise<PodObject>,
    enabled: !!pod && rowOwners === undefined,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const object = objectRead.data as PodObject | undefined
  const owners = rowOwners ?? object?.metadata?.ownerReferences ?? (object ? [] : undefined)
  const noController = owners === undefined ? null : hasNoController(owners)
  const deletionTime = 'deletion_timestamp' in (pod ?? {}) ? (pod as { deletion_timestamp?: string | null }).deletion_timestamp : object?.metadata?.deletionTimestamp
  const terminating = isTerminating(pod?.status, deletionTime)
  const graceOver = graceIsOver(deletionTime, Date.now())
  const podKey = pod ? `${pod.namespace}/${pod.name}` : ''
  const mode = allowedMode(chosenFor.pod === podKey ? chosenFor.mode : 'delete', terminating, graceOver)
  // an Evict the cluster refused stays chosen and shut: the person picks Delete themselves
  const shut = removalShut(mode, evictRefusal !== null)
  useAIContext(pod ? {
    source: 'PodDeleteModal',
    summary: `delete confirm window — Pod ${pod.namespace}/${pod.name}`,
    data: {
      action: 'delete', kind: 'Pod', namespace: pod.namespace, name: pod.name, mode,
      blocked_by_pdb: pdb ? true : undefined, error: error ?? undefined,
    },
  } : null, [pod, mode, pdb, error])
  if (!pod) return null
  const typed = typedFor.pod === pod.name ? typedFor.value : ''
  const setTyped = (value: string) => setTypedFor({ pod: pod.name, value })
  const system = systemObject('Pod', pod.namespace, pod.name, { labels: pod.labels })
  // a system object asks for the name, and so does a pod the API server is made to forget at once
  const needsName = system.reasons.length > 0 || mode === 'force'
  return (
    <Dialog
      alert
      size="sm"
      title={t('podDeleteModal.title')}
      subtitle={<CurrentClusterMark />}
      onClose={onClose}
      busy={isDeleting}
      testId="pod-delete-dialog"
      describedBy={questionId}
      footer={
        <>
          <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={isDeleting} data-initial-focus="">
            {t('common.cancel')}
          </ActionButton>
          <ActionButton size="small" variant="criticalSolid" onClick={() => onConfirm(mode)} loading={isDeleting} disabled={isDeleting || shut || (needsName && typed !== pod.name)} data-testid="pod-delete-confirm">
            {mode === 'evict' ? t('podDelete.modeEvict', { defaultValue: 'Evict' }) : mode === 'force' ? t('podDelete.modeForce', { defaultValue: 'Force delete' }) : t('podDeleteModal.confirm')}
          </ActionButton>
        </>
      }
    >
      <p id={questionId} className="text-sm text-fg-neutral leading-relaxed break-keep">
        <Trans
          i18nKey="podDeleteModal.question"
          values={{ name: pod.name }}
          components={{ kbd: <Badge className="whitespace-normal break-all" /> }}
        />
      </p>
      <p className="text-sm text-fg-neutral-muted mt-3 break-keep">
        {t('podDeleteModal.warning')}
      </p>

      <PodDeleteChoice
        namespace={pod.namespace}
        mode={mode}
        onMode={(next) => setChosenFor({ pod: podKey, mode: next })}
        terminating={terminating}
        graceOver={graceOver}
        seen={seenState(createdSecondsOf((pod as { created_at?: string }).created_at), false)}
        noController={noController}
        ownerCheckFailed={objectRead.isError}
        evictRefusal={evictRefusal}
        pdb={pdb}
        onRetry={() => onConfirm('evict')}
        busy={isDeleting}
      />

      {needsName && (
        <>
          {system.reasons.length > 0 && (
            <WarningBox>
              {[t('common.systemObject.title', { defaultValue: 'This is a system object.' }),
                ...system.reasons.map((r) => `· ${t(`common.systemObject.${r}`)}`)].join('\n')}
            </WarningBox>
          )}
          <TypeToConfirm expected={pod.name} value={typed} onChange={setTyped} />
        </>
      )}

      {error && (
        <div className="mt-4 text-sm text-fg-critical break-words">{error}</div>
      )}
    </Dialog>
  )
}
