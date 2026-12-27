import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Box } from '@/components/ui/Box'
import { Callout } from '@/components/ui/Callout'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { announceDone, clearDone } from '@/services/createdNoticeStore'
import { api, type HelmRollbackResponse } from '@/services/api'
import DiffView from './DiffView'
import { useEndedFailed } from './useEndedFailed'
import { helmWriteFailure } from './writeFailure'

// An empty diff compares what this caller can read of two manifests: the rollback still writes a revision, and values the
// chart does not render or that are hidden from this caller may differ.
export function NoManifestDiff({ canReveal }: { canReveal: boolean }) {
  const { t } = useTranslation()
  return (
    <Box padding="none" className="px-3 py-4 text-sm text-fg-neutral-muted break-words" data-testid="helm-rollback-no-diff">
      {t(canReveal ? 'helmReleaseDetail.rollback.noChange' : 'helmReleaseDetail.rollback.noChangeMasked')}
    </Box>
  )
}

export default function RollbackModal({
  namespace,
  name,
  targetRevision,
  onClose,
}: {
  namespace: string
  name: string
  targetRevision: number
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { has } = usePermission()
  const queryClient = useQueryClient()
  const [preview, setPreview] = useState<HelmRollbackResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  useAIContext({
    source: 'HelmRollbackModal',
    summary: `rollback confirm window — Helm release ${namespace}/${name}, to revision ${targetRevision}`,
    data: { action: 'rollback', release: name, namespace, target_revision: targetRevision, error: error ?? undefined },
  }, [namespace, name, targetRevision, error])

  // Auto-run dry-run on mount so the user sees the diff immediately.
  // Keeping it as a mutation (not a query) mirrors the apply mutation
  // one-hop below and makes success/error handling symmetric.
  const dryRunMutation = useMutation({
    mutationFn: () =>
      api.helm.rollback(namespace, name, { revision: targetRevision, dryRun: true }),
    onSuccess: (data) => {
      setPreview(data)
      setError(null)
    },
    onError: (err: any) => {
      setError(err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.rollback.dryRunFailed', 'The preview (dry run) failed. Try again.'))
    },
  })

  const { sent, endedRevision } = useEndedFailed(namespace, name)
  const endedFailed = endedRevision !== undefined

  const applyMutation = useMutation({
    onMutate: () => {
      clearDone()
      sent()
      setError(null)
    },
    mutationFn: () =>
      api.helm.rollback(namespace, name, { revision: targetRevision, dryRun: false }),
    onSuccess: () => {
      // Invalidate every query that depends on the release's revision
      // state. The list query is keyed by namespace only so we blow
      // away the whole helm-releases namespace rather than tracking
      // each key.
      queryClient.invalidateQueries({ queryKey: ['helm-release', namespace, name] })
      queryClient.invalidateQueries({ queryKey: ['helm-history', namespace, name] })
      queryClient.invalidateQueries({ queryKey: ['helm-releases'] })
      announceDone(window.location.pathname, 'helmReleaseDetail.rollback.done', 'Rolled back {{name}} to revision {{revision}}', { name, revision: targetRevision })
      onClose()
    },
    onError: (err: any) => {
      // a failed or unfinished rollback has written a revision
      queryClient.invalidateQueries({ queryKey: ['helm-release', namespace, name] })
      queryClient.invalidateQueries({ queryKey: ['helm-history', namespace, name] })
      setError(helmWriteFailure(err, 'rollback', t)?.text ?? err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.rollback.rollbackFailed', 'The rollback failed. Check the History tab.'))
    },
  })

  // Fire the dry-run once per mount: react-query's `mutate` is referentially
  // stable, so depending on it does not re-run the effect.
  const { mutate: runDryRun } = dryRunMutation
  useEffect(() => {
    runDryRun()
  }, [runDryRun])

  const diff = preview?.diff ?? ''
  const noChange = preview !== null && diff.trim() === ''
  const loading = dryRunMutation.isPending
  const applying = applyMutation.isPending

  return (
    <Dialog
      title={t('helmReleaseDetail.rollback.title', { rev: targetRevision })}
      subtitle={t('helmReleaseDetail.rollback.subtitle', { namespace, name })}
      size="lgs"
      body="scroll"
      onClose={onClose}
      busy={applying}
      footer={<>
        <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={applying}>
          {t('helmReleaseDetail.rollback.cancel')}
        </ActionButton>
        <ActionButton
          size="small"
          variant="criticalSolid"
          data-testid="helm-rollback-confirm"
          onClick={() => applyMutation.mutate()}
          disabled={loading || applying || (!!error && !endedFailed)}
          progressWords loading={applying}
        >
          {applying
            ? t('helmReleaseDetail.rollback.applying')
            : t('helmReleaseDetail.rollback.apply')}
        </ActionButton>
      </>}
    >
      {loading ? (
        <LoadingSection size={24} />
      ) : error && !endedFailed ? (
        <Callout tone="critical">{error}</Callout>
      ) : (
        <>
          {/* offered again: the reason of the last try stays above the preview */}
          {error && <Callout tone="critical" className="mb-3">{error}</Callout>}
          {noChange ? <NoManifestDiff canReveal={has('resource.secret.reveal')} /> : <DiffView diff={diff} />}
        </>
      )}
    </Dialog>
  )
}
