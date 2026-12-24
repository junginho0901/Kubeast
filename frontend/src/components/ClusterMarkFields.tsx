import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import type { ClusterMarkColor } from '@/services/api/clusters'
import ClusterMark from './ClusterMark'
import { MARK_COLORS, MARK_LABEL_MAX, MARK_STYLE, markProblem, type MarkProblem } from './clusterMarkStyle'

const inputClass = 'mt-1 w-full rounded-lg border border-control bg-slate-900 px-3 py-2 text-sm text-ink focus:border-primary-500 focus:outline-hidden focus:ring-2 focus:ring-primary-500 disabled:opacity-60'

/** The words of a refused label, in the server's meaning (the label is required with a colour, at most 16 characters, no control characters). */
function markProblemText(t: ReturnType<typeof useTranslation>['t'], problem: MarkProblem): string {
  if (problem === 'label') return t('clusterMark.labelRequired')
  if (problem === 'long') return t('clusterMark.tooLong', { defaultValue: 'At most {{max}} characters.', max: MARK_LABEL_MAX })
  return t('clusterMark.noControl', { defaultValue: 'No control characters.' })
}

/**
 * The colour and the label a cluster is shown with: one of four colours, named in words, with the label that goes beside
 * it. With no colour there is no label: the cluster is shown as it was.
 */
export default function ClusterMarkFields({ color, label, onColor, onLabel }: {
  color: ClusterMarkColor | ''
  label: string
  onColor: (c: ClusterMarkColor | '') => void
  onLabel: (l: string) => void
}) {
  const { t } = useTranslation()
  const group = useId()
  const problem = markProblem(color, label)
  const names: Record<ClusterMarkColor | '', string> = {
    '': t('clusterMark.color.none', { defaultValue: 'None' }),
    red: t('clusterMark.color.red', { defaultValue: MARK_STYLE.red.name }),
    amber: t('clusterMark.color.amber', { defaultValue: MARK_STYLE.amber.name }),
    green: t('clusterMark.color.green', { defaultValue: MARK_STYLE.green.name }),
    gray: t('clusterMark.color.gray', { defaultValue: MARK_STYLE.gray.name }),
  }
  const heading = t('clusterMark.title', { defaultValue: 'Color and label' })
  return (
    <fieldset className="mt-4" data-testid="edit-cluster-mark">
      <legend className="block text-xs font-semibold text-slate-400">{heading}</legend>
      <p className="mt-1 text-xs text-slate-400">{t('clusterMark.about', { defaultValue: 'Screens show the label beside the cluster name, with the color as a band along the top. The label is required with a color.' })}</p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2" role="radiogroup" aria-label={heading}>
        {(['', ...MARK_COLORS] as const).map((c) => (
          <label key={c || 'none'} className="inline-flex items-center gap-2 text-sm text-ink">
            <input type="radio" name={group} data-testid={`edit-mark-color-${c || 'none'}`} checked={color === c} onChange={() => onColor(c)} />
            {c && <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${MARK_STYLE[c].fill}`} />}
            {names[c]}
          </label>
        ))}
      </div>
      <label className="mt-3 block text-xs font-semibold text-slate-400" htmlFor={`${group}-label`}>{t('clusterMark.label', { defaultValue: 'Label' })}</label>
      <input
        id={`${group}-label`}
        data-testid="edit-mark-label"
        value={label}
        disabled={!color}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${group}-problem` : undefined}
        onChange={(e) => onLabel(e.target.value)}
        className={inputClass}
      />
      {problem && <p id={`${group}-problem`} role="status" data-testid="edit-mark-problem" className="mt-1 text-xs text-amber-300">{markProblemText(t, problem)}</p>}
      {color && !problem && (
        <p className="mt-2 flex items-center gap-2 text-xs text-slate-400">
          {t('clusterMark.preview', { defaultValue: 'Preview' })}
          <ClusterMark mark={{ color, label: label.trim() }} />
        </p>
      )}
    </fieldset>
  )
}
