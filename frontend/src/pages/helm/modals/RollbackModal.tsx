import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { announceDone, clearDone } from '@/services/createdNoticeStore'
import { api, type HelmRollbackResponse } from '@/services/api'
import DiffView from './DiffView'

// An empty diff compares what this caller can read of two manifests: the rollback still writes a revision, and values the
// chart does not render or that are hidden from this caller may differ.
export function NoManifestDiff({ canReveal }: { canReveal: boolean }) {
  const { t } = useTranslation()
  return (
    <div className="rounded-lg border border-hairline bg-slate-900/40 px-3 py-4 text-sm text-slate-300 break-words" data-testid="helm-rollback-no-diff">
      {t(canReveal ? 'helmReleaseDetail.rollback.noChange' : 'helmReleaseDetail.rollback.noChangeMasked')}
    </div>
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
      setError(err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.rollback.dryRunFailed', 'dry-run failed'))
    },
  })

  const applyMutation = useMutation({
    onMutate: () => clearDone(),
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
      setError(err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.rollback.rollbackFailed', 'rollback failed'))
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
    <ModalOverlay onClose={applying ? () => undefined : onClose}>
      <div
        className="bg-slate-800 border border-hairline rounded-xl shadow-2xl p-5 w-full max-w-3xl max-h-[calc(100vh-2rem)] overflow-y-auto mx-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold text-ink mb-1">
          {t('helmReleaseDetail.rollback.title', { rev: targetRevision })}
        </h3>
        <p className="text-sm text-slate-400 mb-4 break-words">
          {t('helmReleaseDetail.rollback.subtitle', { namespace, name })}
        </p>

        {loading ? (
          <div className="flex items-center justify-center py-10 text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : error ? (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200 break-words">
            {error}
          </div>
        ) : noChange ? (
          <NoManifestDiff canReveal={has('resource.secret.reveal')} />
        ) : (
          <DiffView diff={diff} />
        )}

        <div className="flex flex-wrap justify-end gap-2 mt-4">
          <button
            type="button"
            onClick={onClose}
            disabled={applying}
            className="btn btn-secondary h-9 text-sm disabled:opacity-50"
          >
            {t('helmReleaseDetail.rollback.cancel')}
          </button>
          <button
            type="button"
            data-testid="helm-rollback-confirm"
            onClick={() => applyMutation.mutate()}
            disabled={loading || applying || !!error}
            className="btn h-9 text-sm bg-amber-700 hover-shade text-white disabled:opacity-50 inline-flex items-center gap-2"
          >
            {applying && <Loader2 className="w-4 h-4 animate-spin" />}
            {applying
              ? t('helmReleaseDetail.rollback.applying')
              : t('helmReleaseDetail.rollback.apply')}
          </button>
        </div>
      </div>
    </ModalOverlay>
  )
}
