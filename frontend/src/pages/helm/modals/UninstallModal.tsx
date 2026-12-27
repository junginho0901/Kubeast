import { announceDeleted, clearDone } from '@/services/createdNoticeStore'
import { useEffect, useState, useId } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { Callout } from '@/components/ui/Callout'
import { Checkbox } from '@/components/ui/Checkbox'
import { Field } from '@/components/ui/Field'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Table, TableBody, TableHead } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { useAIContext } from '@/hooks/useAIContext'
import { api, type HelmUninstallResponse, type HelmReleaseResource } from '@/services/api'
import { helmWriteFailure } from './writeFailure'

export default function UninstallModal({
  namespace,
  name,
  onClose,
}: {
  namespace: string
  name: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [typed, setTyped] = useState('')
  const questionId = useId()
  const [keepHistory, setKeepHistory] = useState(false)
  const [preview, setPreview] = useState<HelmUninstallResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  // the delete may still be going on, or has run: it is not sent again from here
  const [open, setOpen] = useState(false)
  useAIContext({
    source: 'HelmUninstallModal',
    summary: `uninstall confirm window — Helm release ${namespace}/${name}`,
    data: { action: 'uninstall', release: name, namespace, keep_history: keepHistory, error: error ?? undefined },
  }, [namespace, name, keepHistory, error])

  const dryRunMutation = useMutation({
    mutationFn: () =>
      api.helm.uninstall(namespace, name, { keepHistory, dryRun: true }),
    onSuccess: (data) => {
      setPreview(data)
      setError(null)
    },
    onError: (err: any) => {
      setError(err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.uninstall.dryRunFailed', 'The preview (dry run) failed. Try again.'))
    },
  })

  const applyMutation = useMutation({
    onMutate: () => clearDone(),
    mutationFn: () =>
      api.helm.uninstall(namespace, name, { keepHistory, dryRun: false }),
    onSuccess: () => {
      // Release is gone — pop the detail cache and route back to the
      // list. The list query invalidation makes the polled refetch
      // hide the row on its next tick.
      queryClient.removeQueries({ queryKey: ['helm-release', namespace, name] })
      queryClient.invalidateQueries({ queryKey: ['helm-releases'] })
      announceDeleted('/helm/releases', { kind: 'HelmRelease', name, namespace })
      navigate('/helm/releases')
    },
    onError: (err: any) => {
      const failure = helmWriteFailure(err, 'uninstall', t)
      setOpen(!!failure?.open)
      queryClient.invalidateQueries({ queryKey: ['helm-releases'] })
      setError(failure?.text ?? err?.response?.data?.detail ?? err?.message ?? t('helmReleaseDetail.uninstall.uninstallFailed', 'Could not uninstall. Check the release status.'))
    },
  })

  // Re-run dry-run whenever keepHistory flips so the preview stays
  // accurate to the chosen option (`mutate` is referentially stable).
  const { mutate: runDryRun } = dryRunMutation
  useEffect(() => {
    runDryRun()
  }, [keepHistory, runDryRun])

  const resources: HelmReleaseResource[] = preview?.resources ?? []
  const loading = dryRunMutation.isPending
  const applying = applyMutation.isPending
  const nameMatches = typed === name

  // the count is known from a preview only: none is read as 0 while it is read or after it failed
  const warning = preview && !loading
    ? t('helmReleaseDetail.uninstall.warning', { count: resources.length })
    : t(error && !loading ? 'helmReleaseDetail.uninstall.warningUnknown' : 'helmReleaseDetail.uninstall.warningReading')

  return (
    <Dialog
      alert
      size="mdl"
      title={t('helmReleaseDetail.uninstall.title', { name })}
      describedBy={questionId}
      subtitle={<span id={questionId} className="text-fg-critical-contrast">{warning}</span>}
      body="scroll"
      onClose={onClose}
      busy={applying}
      footer={<>
        <ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={applying} data-initial-focus="">
          {t('helmReleaseDetail.uninstall.cancel')}
        </ActionButton>
        <ActionButton
          size="small"
          variant="criticalSolid"
          data-testid="helm-uninstall-confirm"
          onClick={() => applyMutation.mutate()}
          disabled={!nameMatches || applying || loading || open}
          progressWords loading={applying}
        >
          {applying
            ? t('helmReleaseDetail.uninstall.applying')
            : t('helmReleaseDetail.uninstall.apply')}
        </ActionButton>
      </>}
    >
      {loading ? (
        <LoadingSection size={24} />
      ) : error && !preview ? (
        <Callout tone="critical">{error}</Callout>
      ) : (
        <div className="max-h-[40vh] overflow-auto rounded-lg border border-stroke-neutral-muted bg-bg-layer-basement">
          <Table size="dense">
            <TableHead sticky className="text-left">
              <tr>
                <th className="px-2 py-1">{t('helmReleaseDetail.resources.col.kind', 'Kind')}</th>
                <th className="px-2 py-1">{t('helmReleaseDetail.resources.col.name', 'Name')}</th>
                <th className="px-2 py-1">{t('helmReleaseDetail.resources.col.namespace', 'Namespace')}</th>
              </tr>
            </TableHead>
            <TableBody className="text-fg-neutral">
              {resources.map((r, i) => (
                <tr key={`${r.kind}/${r.namespace ?? ''}/${r.name}/${i}`}>
                  <td className="px-2 py-1">{r.kind}</td>
                  <td className="px-2 py-1">{r.name}</td>
                  <td className="px-2 py-1 text-fg-neutral-muted">{r.namespace ?? '-'}</td>
                </tr>
              ))}
              {resources.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-2 py-2 text-center text-fg-neutral-subtle">
                    —
                  </td>
                </tr>
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="mt-4">
        <Checkbox
          checked={keepHistory}
          disabled={applying}
          onCheckedChange={setKeepHistory}
          label={t('helmReleaseDetail.uninstall.keepHistory')}
        />
      </div>

      <Field className="mt-4" label={t('helmReleaseDetail.uninstall.confirmLabel', { name })}>
        {(ids) => (
          <TextField
            {...ids}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            disabled={applying}
            placeholder={name}
            className="w-full"
          />
        )}
      </Field>

      {error && preview && (
        <p className="mt-3 text-sm text-fg-critical-contrast break-words">{error}</p>
      )}
    </Dialog>
  )
}
