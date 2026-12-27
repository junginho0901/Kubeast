import { announceDone, clearDone } from '@/services/createdNoticeStore'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Box } from '@/components/ui/Box'
import { Callout } from '@/components/ui/Callout'
import { Checkbox } from '@/components/ui/Checkbox'
import { useAIContext } from '@/hooks/useAIContext'
import { api, type HelmUpgradeResponse } from '@/services/api'
import DiffView from './DiffView'
import { diffForChat } from './textForChat'
import { failedPreview } from './upgradePreview'
import { useEndedFailed } from './useEndedFailed'
import { helmWriteFailure } from './writeFailure'

export default function UpgradePreviewModal({
  namespace,
  name,
  values,
  preview: opened,
  onClose,
  onApplied,
}: {
  namespace: string
  name: string
  values: string
  preview: HelmUpgradeResponse
  onClose: () => void
  onApplied: () => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [preview, setPreview] = useState(opened)
  const [error, setError] = useState<string | null>(null)
  // another revision arrived after this preview: it is not what would be written over
  const [moved, setMoved] = useState(false)
  // resources the stored chart does not render that the save deletes: from the preview, or from a save refused for them
  const [removes, setRemoves] = useState(preview.removes ?? [])
  const [confirmed, setConfirmed] = useState(false)
  // the write ran out of time or may still be going on: it is sent again only once it is known to have ended failed
  const [ranOut, setRanOut] = useState(false)
  const { sent, endedRevision } = useEndedFailed(namespace, name)

  const applyMutation = useMutation({
    onMutate: () => {
      clearDone()
      sent(preview.fromRevision)
    },
    mutationFn: () =>
      api.helm.upgradeValues(namespace, name, { values, dryRun: false, fromRevision: preview.fromRevision, ...(confirmed ? { confirmRemoved: removes } : {}) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['helm-release', namespace, name] })
      queryClient.invalidateQueries({ queryKey: ['helm-history', namespace, name] })
      queryClient.invalidateQueries({ queryKey: ['helm-section', namespace, name, 'values'] })
      queryClient.invalidateQueries({ queryKey: ['helm-section', namespace, name, 'manifest'] })
      queryClient.invalidateQueries({ queryKey: ['helm-releases'] })
      announceDone(window.location.pathname, 'helmReleaseDetail.upgrade.done', 'Upgraded {{name}}', { name })
      onApplied()
    },
    onError: (err: any) => {
      const failure = helmWriteFailure(err, 'upgrade', t)
      if (failure) {
        setRanOut(true)
        setError(failure.text)
        queryClient.invalidateQueries({ queryKey: ['helm-release', namespace, name] })
        queryClient.invalidateQueries({ queryKey: ['helm-history', namespace, name] })
        return
      }
      if (err?.response?.data?.code === 'release_moved') {
        setMoved(true)
        setError(t('helmReleaseDetail.upgrade.releaseMoved', 'The release changed after this preview, so nothing was saved. Close this, preview again and check the difference.'))
        queryClient.invalidateQueries({ queryKey: ['helm-release', namespace, name] })
        queryClient.invalidateQueries({ queryKey: ['helm-history', namespace, name] })
        queryClient.invalidateQueries({ queryKey: ['helm-section', namespace, name] })
        return
      }
      if (err?.response?.data?.code === 'removes_resources') {
        setRemoves(err.response.data.removes ?? [])
        setConfirmed(false)
      }
      setError(err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.upgrade.upgradeFailed', 'The upgrade failed. Check the History tab.'))
    },
  })

  // the same values again, onto the revision the release is at now
  const previewMutation = useMutation({
    mutationFn: () => api.helm.upgradeValues(namespace, name, { values, dryRun: true }),
    onSuccess: (data) => {
      setPreview(data)
      setRemoves(data.removes ?? [])
      setConfirmed(false)
      setMoved(false)
      setRanOut(false)
      setError(null)
    },
    onError: (err: any) => setPreview(failedPreview(err, t('helmReleaseDetail.upgrade.dryRunFailed', 'The preview (dry run) failed. Try again.'))),
  })

  const diff = preview.diff ?? ''
  const noDiff = diff.trim() === ''
  const changedMasked = preview.changed_masked ?? []
  // nothing differs from a revision that failed: it holds these values already, and applying them is the retry
  const sameAsFailed = noDiff && !preview.values_changed && preview.fromStatus === 'failed'
  const noChange = noDiff && !preview.values_changed && !sameAsFailed
  const applying = applyMutation.isPending
  // the write ended as a failed revision, and a save from a preview of an older one is refused
  const needsPreview = !applying && endedRevision !== undefined && preview.fromRevision < endedRevision
  // the same values that failed again are now in the revision this write made
  const failedRevision = needsPreview ? endedRevision : preview.fromRevision
  const hiddenPart = changedMasked.length > 0 ? `, hidden values written or cleared: ${changedMasked.join(', ')}` : ''
  const whatChanges = sameAsFailed ? `same values as failed revision ${failedRevision}, applying sends them again` : noChange ? 'no change' : `${noDiff ? 'no manifest diff, values changed' : 'manifest diff present'}${hiddenPart}`

  useAIContext(preview.failed ? {
    source: 'HelmUpgradePreview',
    summary: `Helm release ${namespace}/${name} upgrade preview failed — nothing to apply: ${preview.failed}`,
    data: { release: name, namespace, diff: '', preview_error: preview.failed },
  } : {
    source: 'HelmUpgradePreview',
    summary: `Helm release ${namespace}/${name} upgrade preview — from revision ${preview.fromRevision}, ${whatChanges}`,
    data: { release: name, namespace, from_revision: preview.fromRevision, deletes_unrendered: removes.length ? removes : undefined, chart_version: preview.chartVersion, ...diffForChat(diff), kept_masked: preview.kept_masked, changed_masked: preview.changed_masked, values_changed: preview.values_changed, error: error ?? undefined },
  }, [namespace, name, preview, diff, whatChanges, error, removes])

  return (
    <Dialog
      title={t('helmReleaseDetail.upgrade.title')}
      subtitle={t('helmReleaseDetail.upgrade.subtitle', { namespace, name })}
      size="lgs"
      body="scroll"
      onClose={onClose}
      busy={applying}
      footer={<>
        <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={applying}>
          {t('helmReleaseDetail.upgrade.cancel')}
        </ActionButton>
        {needsPreview ? (
          <ActionButton
            size="small"
            variant="brandSolid"
            data-testid="helm-upgrade-preview-again"
            onClick={() => previewMutation.mutate()}
            disabled={previewMutation.isPending}
            progressWords loading={previewMutation.isPending}
          >
            {t('helmReleaseDetail.upgrade.preview')}
          </ActionButton>
        ) : (
          <ActionButton
            size="small"
            variant="brandSolid"
            data-testid="helm-upgrade-confirm"
            onClick={() => applyMutation.mutate()}
            disabled={applying || noChange || moved || (ranOut && endedRevision === undefined) || !!preview.failed || (removes.length > 0 && !confirmed)}
            progressWords loading={applying}
          >
            {applying
              ? t('helmReleaseDetail.upgrade.applying')
              : t('helmReleaseDetail.upgrade.apply')}
          </ActionButton>
        )}
      </>}
    >
      {!!preview.kept_masked?.length && (
        <p className="text-sm text-fg-neutral-muted mb-4 break-words" data-testid="helm-upgrade-kept-masked">
          {t('helmReleaseDetail.upgrade.keptMasked', { names: preview.kept_masked.join(', ') })}
        </p>
      )}
      {changedMasked.length > 0 && (
        <p className="text-sm text-fg-neutral-muted mb-4 break-words" data-testid="helm-upgrade-changed-masked">
          {t('helmReleaseDetail.upgrade.changedMasked', { names: changedMasked.join(', ') })}
        </p>
      )}

      {removes.length > 0 && (
        <div className="mb-4 space-y-2" data-testid="helm-upgrade-removes">
          <Callout tone="critical">
            <p>{t('helmReleaseDetail.upgrade.removesIntro')}</p>
            <ul className="mt-1 break-all">
              {removes.map((r) => <li key={`${r.kind}/${r.namespace ?? ''}/${r.name}`}>{r.kind} {r.namespace ? `${r.namespace}/` : ''}{r.name}</li>)}
            </ul>
          </Callout>
          <Checkbox checked={confirmed} disabled={applying} onCheckedChange={setConfirmed} label={t('helmReleaseDetail.upgrade.removesConfirm')} />
        </div>
      )}

      {preview.failed ? (
        <Callout tone="critical" className="whitespace-pre-wrap" data-testid="helm-upgrade-preview-failed">{preview.failed}</Callout>
      ) : noDiff ? (
        <Box padding="none" className="px-3 py-4 text-sm text-fg-neutral-muted">
          {sameAsFailed
            ? t('helmReleaseDetail.upgrade.sameAsFailed', { revision: failedRevision })
            : noChange ? t('helmReleaseDetail.upgrade.noChange') : t('helmReleaseDetail.upgrade.noDiffValuesChange')}
        </Box>
      ) : (
        <DiffView diff={diff} />
      )}

      {needsPreview && <p className="mt-3 text-sm text-fg-neutral-muted break-words">{t('helmReleaseDetail.upgrade.previewAgainNote')}</p>}
      {error && <p className="mt-3 text-sm text-fg-critical-contrast break-words">{error}</p>}
    </Dialog>
  )
}
