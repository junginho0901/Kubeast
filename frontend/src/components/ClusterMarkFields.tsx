import { useTranslation } from 'react-i18next'

import { Field, Fieldset } from '@/components/ui/Field'
import { RadioGroup } from '@/components/ui/RadioGroup'
import { TextField } from '@/components/ui/TextField'
import type { ClusterMarkColor } from '@/services/api/clusters'
import ClusterMark from './ClusterMark'
import { MARK_COLORS, MARK_LABEL_MAX, MARK_STYLE, markProblem, type MarkProblem } from './clusterMarkStyle'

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
    <div className="mt-4" data-testid="edit-cluster-mark">
      <Fieldset label={heading}>
        <p className="text-xs text-fg-neutral-muted">{t('clusterMark.about', { defaultValue: 'Screens show the label beside the cluster name, with the color as a band along the top. The label is required with a color.' })}</p>
        <RadioGroup
          aria-label={heading}
          orientation="horizontal"
          value={color}
          onValueChange={(c) => onColor(c as ClusterMarkColor | '')}
          options={(['', ...MARK_COLORS] as const).map((c) => ({
            value: c,
            testId: `edit-mark-color-${c || 'none'}`,
            label: (
              <span className="inline-flex items-center gap-2 text-fg-neutral">
                {c && <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${MARK_STYLE[c].fill}`} />}
                {names[c]}
              </span>
            ),
          }))}
        />
      </Fieldset>
      <Field
        className="mt-3"
        label={t('clusterMark.label', { defaultValue: 'Label' })}
        hint={problem ? <span role="status" data-testid="edit-mark-problem" className="text-fg-warning-contrast">{markProblemText(t, problem)}</span> : undefined}
      >
        {(ids) => (
          <TextField
            {...ids}
            data-testid="edit-mark-label"
            value={label}
            disabled={!color}
            aria-invalid={problem ? true : undefined}
            onChange={(e) => onLabel(e.target.value)}
            className="w-full"
          />
        )}
      </Field>
      {color && !problem && (
        <p className="mt-2 flex items-center gap-2 text-xs text-fg-neutral-muted">
          {t('clusterMark.preview', { defaultValue: 'Preview' })}
          <ClusterMark mark={{ color, label: label.trim() }} />
        </p>
      )}
    </div>
  )
}
