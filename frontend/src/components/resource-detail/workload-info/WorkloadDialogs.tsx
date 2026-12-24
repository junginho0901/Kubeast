import { useTranslation } from 'react-i18next'
import { ActionFailure } from '@/components/ActionFailure'
import { DialogClose } from '@/components/DialogClose'
import { modalButton } from '@/components/modalStyles'
import { ModalOverlay } from '@/components/ModalOverlay'
import { useAIContext } from '@/hooks/useAIContext'
import { fmtRel } from '../detailFormat'
import { Tx } from '../DetailCommon'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import RevisionDiffPanel from './RevisionDiffPanel'
import { ListReadFailure } from '../DescribeFailure'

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
    summary: `${action === 'rollback' ? 'rollback' : 'run now'} confirm window — ${target}`,
    data: { action, target, selected_revision: action === 'rollback' ? selectedRevision : undefined },
  } : null, [action, target, selectedRevision])

  return (
    <>
      {triggerToast && (
        <div
          role={triggerToast.type === 'error' ? 'alert' : 'status'}
          data-testid="workload-action-toast"
          className={`fixed bottom-20 right-4 z-50 max-w-md snackbar ${
            triggerToast.type === 'success' ? 'bg-emerald-700 text-white' : 'bg-red-600 text-white'
          }`}
        >
          <span className="break-words">{triggerToast.message}</span>
          <button type="button" onClick={dismissToast} aria-label={tr('common.close', 'Close')} className="shrink-0 opacity-80 hover:opacity-100 hit-area-40">✕</button>
        </div>
      )}

      {triggerDialogOpen && (
        <ModalOverlay onClose={() => { if (!triggerMut.isPending) setTriggerDialogOpen(false) }}>
          <div className="dialog relative p-5 w-full max-w-md" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-ink mb-3 pr-10">{tr('cronjob.runNow', 'Run now')}</h3>
            <p className="text-sm text-slate-300 mb-6">
              {tr('cronjob.runNowConfirm', 'Are you sure you want to trigger a manual job from this CronJob?')}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                onClick={() => setTriggerDialogOpen(false)}
                disabled={triggerMut.isPending}
                className={modalButton.cancel}
              >{tr('rollback.cancel', 'Cancel')}</button>
              <button
                data-testid="cronjob-run-now-confirm"
                onClick={() => triggerMut.mutate()}
                disabled={triggerMut.isPending}
                className={modalButton.primary}
              >{triggerMut.isPending ? '...' : tr('cronjob.runNow', 'Run now')}</button>
            </div>
            <DialogClose onClose={() => setTriggerDialogOpen(false)} disabled={triggerMut.isPending} />
          </div>
        </ModalOverlay>
      )}

      {rollbackDialogOpen && (
        <ModalOverlay onClose={() => { if (!rollbackMut.isPending) setRollbackDialogOpen(false) }}>
          <div className={`dialog relative p-5 w-full ${diffOn ? 'max-w-4xl max-h-[90vh] flex flex-col' : 'max-w-lg'}`} data-testid="rollback-dialog" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-ink mb-3 pr-10">{tr('rollback.title', 'Rollback')}</h3>
            <div className={diffOn ? 'min-h-0 flex-1 overflow-y-auto' : undefined} data-testid="rollback-body">
            <p className="text-sm text-slate-400 mb-4">{tr('rollback.selectRevision', 'Select a revision to rollback to')}</p>
            {!revisions && revisionsError ? (
              <ListReadFailure error={revisionsError} list="Revisions" />
            ) : !revisions ? (
              <p className="text-xs text-slate-400 py-4 text-center"><Tx>Loading...</Tx></p>
            ) : revisions.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center"><Tx>No revisions found</Tx></p>
            ) : (
              <div className="max-h-[300px] overflow-auto space-y-1">
                {revisions.map((rev: any) => (
                  <label
                    key={rev.revision}
                    className={`flex items-center gap-3 px-3 py-2 rounded-lg cursor-pointer text-xs ${
                      rev.is_current ? 'opacity-50 cursor-not-allowed bg-slate-700/30' : 'hover:bg-slate-700/60'
                    } ${selectedRevision === rev.revision ? 'bg-slate-700/60 border border-primary-500' : 'border border-transparent'}`}
                  >
                    <input
                      type="radio"
                      name="revision"
                      value={rev.revision}
                      checked={selectedRevision === rev.revision}
                      disabled={rev.is_current}
                      onChange={() => setSelectedRevision(rev.revision)}
                      className="accent-primary-500"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-ink font-medium">
                        {tr('rollback.revision', 'Revision')} {rev.revision}
                        {rev.is_current && <span className="ml-2 text-emerald-400">({tr('rollback.current', 'Current')})</span>}
                      </div>
                      {Array.isArray(rev.images) && rev.images.length > 0 && (
                        <div className="text-slate-400 truncate">{rev.images.join(', ')}</div>
                      )}
                      {rev.created_at && <div className="text-slate-500">{fmtRel(rev.created_at)}</div>}
                    </div>
                  </label>
                ))}
              </div>
            )}
            {diffOn && workload && selectedRevision != null && currentRevision != null && selectedRevision !== currentRevision && (
              <>
                <p className="mt-3 text-xs text-slate-400">{tr('revisionDiff.rollbackChanges', 'What this rollback changes:')}</p>
                <RevisionDiffPanel namespace={workload.namespace} name={workload.name} kind={workload.kind} from={currentRevision} to={selectedRevision} />
              </>
            )}
            </div>
            <ActionFailure error={rollbackMut.error} action="rollback" testId="rollback-error" className="mt-3 shrink-0" />
            <div className="flex flex-wrap justify-end gap-2 mt-4 shrink-0">
              <button
                onClick={() => { setRollbackDialogOpen(false); setSelectedRevision(null) }}
                disabled={rollbackMut.isPending}
                className={modalButton.cancel}
              >{tr('rollback.cancel', 'Cancel')}</button>
              <button
                data-testid="workload-rollback-confirm"
                onClick={() => { if (selectedRevision != null) rollbackMut.mutate(selectedRevision) }}
                disabled={rollbackMut.isPending || selectedRevision == null}
                className={modalButton.danger}
              >{rollbackMut.isPending ? '...' : tr('rollback.confirm', 'Rollback')}</button>
            </div>
            <DialogClose onClose={() => { setRollbackDialogOpen(false); setSelectedRevision(null) }} disabled={rollbackMut.isPending} />
          </div>
        </ModalOverlay>
      )}
    </>
  )
}
