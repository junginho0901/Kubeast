import { useContext, useEffect, useId } from 'react'
import { useTranslation } from 'react-i18next'
import { SnackbarContext } from '@/components/ui/snackbarContext'
import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { RadioGroup } from '@/components/ui/RadioGroup'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { useAIContext } from '@/hooks/useAIContext'
import { fmtRel } from '../detailFormat'
import { Tx } from '../DetailCommon'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import RevisionDiffPanel from './RevisionDiffPanel'
import { ListReadFailure } from '../DescribeFailure'
import { LoadingSection } from '@/components/ui/LoadingSection'

interface TriggerToast {
  type: 'success' | 'error'
  message: string
}

interface Props {
  // "<Kind> <namespace>/<name>", for the floating chat
  target: string
  // the workload, for the revision diff under the rollback list
  workload?: { namespace: string; name: string; kind: string }
  triggerToast: TriggerToast | null
  dismissToast: () => void
  triggerDialogOpen: boolean
  setTriggerDialogOpen: (open: boolean) => void
  triggerMut: { isPending: boolean; mutate: () => void }
  rollbackDialogOpen: boolean
  setRollbackDialogOpen: (open: boolean) => void
  rollbackMut: { isPending: boolean; mutate: (revision: number) => void; error?: unknown }
  revisions: any
  // the revisions read failed or was refused
  revisionsError?: unknown
  selectedRevision: number | null
  setSelectedRevision: (revision: number | null) => void
}

export default function WorkloadDialogs({
  target,
  workload,
  triggerToast,
  dismissToast,
  triggerDialogOpen,
  setTriggerDialogOpen,
  triggerMut,
  rollbackDialogOpen,
  setRollbackDialogOpen,
  rollbackMut,
  revisions,
  revisionsError,
  selectedRevision,
  setSelectedRevision,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, o?: Record<string, any>) => t(key, { defaultValue: fallback, ...o })
  const diffOn = useClusterFeatures().data?.timelineDiff?.enabled === true
  const currentRevision = Array.isArray(revisions) ? revisions.find((r: any) => r.is_current)?.revision : undefined
  const action = triggerDialogOpen ? 'run now' : rollbackDialogOpen ? 'rollback' : null
  useAIContext(action ? {
    source: 'WorkloadDialogs',
    part: false,
    summary: `${action === 'rollback' ? 'rollback' : 'run now'} confirm window — ${target}`,
    data: { action, target, selected_revision: action === 'rollback' ? selectedRevision : undefined },
  } : null, [action, target, selectedRevision])

  const snackbar = useContext(SnackbarContext)
  const noticeKey = `drawer:workload:${target}`
  useEffect(() => {
    if (triggerMut.isPending) snackbar?.clear(noticeKey)
  }, [triggerMut.isPending, noticeKey, snackbar])

  const closeRollback = () => { setRollbackDialogOpen(false); setSelectedRevision(null) }

  const questionId = useId()
  return (
    <>
      {triggerToast && (
        <SnackbarNotice
          message={triggerToast.type === 'success' || triggerToast.message.includes(target) ? triggerToast.message : `${target}: ${triggerToast.message}`}
          noticeKey={noticeKey}
          tone={triggerToast.type === 'success' ? 'positive' : 'critical'}
          testId="workload-action-toast"
          onShown={dismissToast}
        />
      )}

      <Dialog
        alert
        size="sm"
        open={triggerDialogOpen}
        describedBy={questionId}
        title={tr('cronjob.runNow', 'Run now')}
        onClose={() => setTriggerDialogOpen(false)}
        busy={triggerMut.isPending}
        footer={
          <>
            <ActionButton size="small" className="hit-area-40" onClick={() => setTriggerDialogOpen(false)} disabled={triggerMut.isPending} data-initial-focus="">{tr('rollback.cancel', 'Cancel')}</ActionButton>
            <ActionButton
              size="small"
              variant="brandSolid"
              data-testid="cronjob-run-now-confirm"
              onClick={() => triggerMut.mutate()}
              loading={triggerMut.isPending}
              disabled={triggerMut.isPending}
            >{tr('cronjob.runNow', 'Run now')}</ActionButton>
          </>
        }
      >
        <p id={questionId} className="text-sm text-fg-neutral">
          {tr('cronjob.runNowConfirm', 'Run a Job from this CronJob now?')}
        </p>
      </Dialog>

      {rollbackDialogOpen && (
        <Dialog
          size={diffOn ? 'lg' : 'smd'}
          body={diffOn ? 'fill' : 'plain'}
          testId="rollback-dialog"
          title={tr('rollback.title', 'Rollback')}
          onClose={closeRollback}
          busy={rollbackMut.isPending}
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={closeRollback} disabled={rollbackMut.isPending}>{tr('rollback.cancel', 'Cancel')}</ActionButton>
              <ActionButton
                size="small"
                variant="criticalSolid"
                data-testid="workload-rollback-confirm"
                onClick={() => { if (selectedRevision != null) rollbackMut.mutate(selectedRevision) }}
                loading={rollbackMut.isPending}
                disabled={rollbackMut.isPending || selectedRevision == null}
              >{tr('rollback.confirm', 'Rollback')}</ActionButton>
            </>
          }
        >
          <div className={diffOn ? 'min-h-0 flex-1 overflow-y-auto' : undefined} data-testid="rollback-body">
            <p className="text-sm text-fg-neutral-muted mb-4">{tr('rollback.selectRevision', 'Select a revision to rollback to')}</p>
            {!revisions && revisionsError ? (
              <ListReadFailure error={revisionsError} list="Revisions" />
            ) : !revisions ? (
              <LoadingSection size={24} label={<Tx>Loading...</Tx>} />
            ) : revisions.length === 0 ? (
              <p className="text-xs text-fg-neutral-muted py-4 text-center"><Tx>No revisions found</Tx></p>
            ) : (
              <div className="max-h-[300px] overflow-auto">
                <RadioGroup
                  aria-label={tr('rollback.selectRevision', 'Select a revision to rollback to')}
                  name="revision"
                  boxed
                  value={selectedRevision == null ? '' : String(selectedRevision)}
                  onValueChange={(v) => setSelectedRevision(Number(v))}
                  options={revisions.map((rev: any) => ({
                    value: String(rev.revision),
                    disabled: rev.is_current,
                    label: (
                      <span className="block min-w-0 text-xs">
                        <span className="block font-medium text-fg-neutral">
                          {tr('rollback.revision', 'Revision')} {rev.revision}
                          {rev.is_current && <span className="ml-2 text-fg-positive">({tr('rollback.current', 'Current')})</span>}
                        </span>
                        {Array.isArray(rev.images) && rev.images.length > 0 && (
                          <span className="block truncate text-fg-neutral-muted">{rev.images.join(', ')}</span>
                        )}
                        {rev.created_at && <span className="block text-fg-neutral-subtle">{fmtRel(rev.created_at)}</span>}
                      </span>
                    ),
                  }))}
                />
              </div>
            )}
            {diffOn && workload && selectedRevision != null && currentRevision != null && selectedRevision !== currentRevision && (
              <>
                <p className="mt-3 text-xs text-fg-neutral-muted">{tr('revisionDiff.rollbackChanges', 'What this rollback changes:')}</p>
                <RevisionDiffPanel namespace={workload.namespace} name={workload.name} kind={workload.kind} from={currentRevision} to={selectedRevision} />
              </>
            )}
          </div>
          <ActionFailure error={rollbackMut.error} action="rollback" testId="rollback-error" className="mt-3 shrink-0" />
        </Dialog>
      )}
    </>
  )
}
