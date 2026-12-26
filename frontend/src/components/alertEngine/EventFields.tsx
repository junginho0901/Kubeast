import { useTranslation } from 'react-i18next'

import type { RuleForm } from '@/components/alertEngine/model'
import { Chip, ChipGroup } from '@/components/ui/Chip'
import { Field, Fieldset } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'

const GROUP_KEYS = ['namespace', 'kind', 'name', 'reason']
const LISTS = ['reasons', 'kinds', 'include', 'exclude', 'involvedNames', 'messageRegex'] as const

// What an event rule counts: which events, over how long, how many, grouped by what.
export default function EventFields({ form, set }: { form: RuleForm; set: (patch: Partial<RuleForm>) => void }) {
  const { t } = useTranslation()
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {LISTS.map((key) => (
          <Field key={key} label={t(`alertEngine.event.${key}`)} hint={key === 'reasons' ? t('alertEngine.event.listHint') : undefined}>
            {(ids) => <TextField {...ids} size="small" mono value={form[key]} onChange={(e) => set({ [key]: e.target.value })} data-testid={`engine-event-${key}`} />}
          </Field>
        ))}
      </div>
      <p className="text-xs text-fg-neutral-muted">{t('alertEngine.event.warningOnly')}</p>
      <div className="flex flex-wrap items-start gap-3">
        <Field label={t('alertEngine.event.windowS')} className="w-44">
          {(ids) => <TextField {...ids} size="small" type="number" min={120} max={3600} value={form.windowS} onChange={(e) => set({ windowS: Number(e.target.value) })} />}
        </Field>
        <Field label={t('alertEngine.event.threshold')} className="w-44">
          {(ids) => <TextField {...ids} size="small" type="number" min={1} value={form.threshold} onChange={(e) => set({ threshold: Number(e.target.value) })} />}
        </Field>
        <Fieldset label={t('alertEngine.event.groupBy')}>
          <ChipGroup className="min-h-9">
            {GROUP_KEYS.map((k) => (
              <Chip key={k} size="tiny" selected={form.groupBy.includes(k)} onClick={() => set({ groupBy: form.groupBy.includes(k) ? form.groupBy.filter((g) => g !== k) : [...form.groupBy, k] })}>{k}</Chip>
            ))}
          </ChipGroup>
          {form.groupBy.length === 0 && <p className="text-xs text-fg-warning-contrast">{t('alertEngine.event.groupByNone')}</p>}
        </Fieldset>
      </div>
    </>
  )
}
