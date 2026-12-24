import { useTranslation } from 'react-i18next'
import { WarningBox } from '@/components/TypeToConfirm'
import { ResourceLink } from './ResourceLink'
import { podRemovalModes, type PdbBlock, type PodRemovalMode, type SeenState } from './podRemoval'

interface Props {
  namespace: string
  mode: PodRemovalMode
  onMode: (mode: PodRemovalMode) => void
  terminating: boolean
  /** the pod's deletion time has come: Force delete is offered only then */
  graceOver?: boolean
  /** whether the pod shown is known (a removal names it); reading shuts the buttons, unknown says it could not be confirmed */
  seen?: SeenState
  /** true: nothing owns the pod; false: a controller does; null: not read yet */
  noController: boolean | null
  /** the read of the pod's owners failed: said, not taken as "a controller owns it" */
  ownerCheckFailed?: boolean
  /** the cluster's words when it refused the caller an eviction: Evict is shut, Delete stays */
  evictRefusal: string | null
  /** a PodDisruptionBudget refused the eviction now */
  pdb: PdbBlock | null
  onRetry: () => void
  busy: boolean
}

// The choice of how a pod is removed, shared by Cluster View's Delete pod window and the drawer's. Evict that a budget
// refuses stays in the window with the reason; it never turns into a delete by itself.
export function PodDeleteChoice({ namespace, mode, onMode, terminating, graceOver = true, seen = 'known', noController, ownerCheckFailed, evictRefusal, pdb, onRetry, busy }: Props) {
  const { t } = useTranslation()
  const label: Record<PodRemovalMode, string> = {
    delete: t('podDelete.modeDelete', { defaultValue: 'Delete' }),
    evict: t('podDelete.modeEvict', { defaultValue: 'Evict' }),
    force: t('podDelete.modeForce', { defaultValue: 'Force delete' }),
  }
  return (
    <div className="mt-4" data-testid="pod-delete-choice">
      {seen === 'reading' && (
        <p className="mb-3 text-sm text-slate-400" data-testid="pod-seen-reading">
          {t('podDelete.seenReading', { defaultValue: 'Reading the pod. Removing it waits until it is read.' })}
        </p>
      )}
      {seen === 'unknown' && (
        <p className="mb-3 text-sm text-amber-300 [overflow-wrap:anywhere]" data-testid="pod-seen-unknown">
          {t('podDelete.seenUnknown', { defaultValue: 'Could not confirm this is the pod you were looking at.' })}
        </p>
      )}
      {noController && (
        <p className="mb-3 text-sm text-amber-300 px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg [overflow-wrap:anywhere]" data-testid="pod-no-controller">
          {t('podDelete.noController', { defaultValue: 'Nothing will create this pod again.' })}
        </p>
      )}
      {ownerCheckFailed && (
        <p className="mb-3 text-sm text-amber-300 [overflow-wrap:anywhere]" data-testid="pod-owner-unread">
          {t('podDelete.ownerUnread', { defaultValue: 'Could not read whether anything creates this pod again.' })}
        </p>
      )}
      <div role="radiogroup" aria-label={t('podDelete.how', { defaultValue: 'How to remove the pod' })} className="flex flex-col gap-2">
        {podRemovalModes(terminating, graceOver).map((m) => {
          const shut = m === 'evict' && evictRefusal !== null
          return (
            <label key={m} className={`flex flex-wrap items-baseline gap-x-2 text-sm ${shut ? 'text-slate-500' : 'text-slate-300'}`}>
              <input
                type="radio"
                name="pod-removal-mode"
                data-testid={`pod-mode-${m}`}
                checked={mode === m}
                disabled={busy || shut}
                onChange={() => onMode(m)}
                className="w-4 h-4 border-slate-500 bg-slate-700"
              />
              <span>{label[m]}</span>
              {m === 'evict' && !shut && <span className="text-xs text-slate-400">{t('podDelete.evictHint', { defaultValue: 'Respects PodDisruptionBudgets' })}</span>}
            </label>
          )
        })}
      </div>
      {evictRefusal !== null && !terminating && (
        <p className="mt-2 text-sm text-red-400 [overflow-wrap:anywhere]" data-testid="pod-evict-refused">
          {t('podDelete.evictRefused', { reason: evictRefusal, defaultValue: 'Evict is not available: {{reason}}' })}
        </p>
      )}
      {mode === 'force' && <WarningBox>{t('podDelete.forceWarning', { defaultValue: 'The API server forgets this pod at once. Its containers may still be running on the node, and a StatefulSet can then have two pods with the same name.' })}</WarningBox>}
      {pdb && mode === 'evict' && (
        <div role="alert" className="mt-3 text-sm text-red-300 px-3 py-2 bg-red-500/10 border border-red-500/30 rounded-lg [overflow-wrap:anywhere]" data-testid="pod-pdb-blocked">
          <p className="font-semibold">{t('podDelete.pdbBlocked', { defaultValue: 'Not evicted: a PodDisruptionBudget does not allow it now.' })}</p>
          {pdb.message && <p className="mt-1">{pdb.message}</p>}
          {pdb.pdb && (
            <p className="mt-1">
              <ResourceLink kind="PodDisruptionBudget" name={pdb.pdb} namespace={namespace} />
            </p>
          )}
          <button
            type="button"
            data-testid="pod-evict-retry"
            className="mt-2 px-3 py-1 rounded-lg border border-red-500/40 text-red-200 hover:bg-red-500/20 disabled:opacity-50"
            onClick={onRetry}
            disabled={busy}
          >
            {t('podDelete.tryAgain', { defaultValue: 'Try again' })}
          </button>
        </div>
      )}
      {pdb && mode === 'delete' && (
        <p className="mt-2 text-xs text-slate-400" data-testid="pod-delete-skips-pdb">
          {t('podDelete.deleteSkipsPdb', { defaultValue: 'Delete does not check PodDisruptionBudgets.' })}
        </p>
      )}
    </div>
  )
}
