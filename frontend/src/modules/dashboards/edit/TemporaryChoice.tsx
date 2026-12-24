import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Box } from '@/components/ui/Box'
import Select from '@/components/ui/Select'

import { hourChoices, hourLabel } from '../temporary'
import { Toggle } from './controls'

// A new dashboard may end by itself: a checkbox and, once it is on, the hours it lasts. It is drawn only while the
// service has temporary dashboards on (GET /dashboards/temporary answered), and only for a dashboard not yet saved.
export default function TemporaryChoice({ hours, maxHours, onChange }: { hours: number | null; maxHours: number; onChange: (hours: number | null) => void }) {
  const { t } = useTranslation()
  const id = useId()
  const choices = hourChoices(maxHours)
  if (choices.length === 0) return null
  return (
    <Box padding="sm" className="flex flex-col gap-2" data-testid="settings-temporary">
      <Toggle on={hours !== null} onChange={(on) => onChange(on ? choices[Math.min(2, choices.length - 1)] : null)} testId="settings-temporary-on">
        {t('dashboards.temporary.make')}
      </Toggle>
      <p className="text-xs text-fg-neutral-muted">{t('dashboards.temporary.makeHint', { max: maxHours })}</p>
      {hours !== null && (
        <div className="flex items-center gap-2">
          <label htmlFor={id} className="text-xs font-semibold text-fg-neutral">{t('dashboards.temporary.hours')}</label>
          <Select
            id={id}
            size="xsmall"
            placement="auto"
            className="w-40"
            value={String(hours)}
            onChange={(v) => onChange(Number(v))}
            options={choices.map((h) => {
              const l = hourLabel(h)
              return { value: String(h), label: t(`dashboards.temporary.${l.key}`, { count: l.count }) }
            })}
            testId="settings-temporary-hours"
          />
        </div>
      )}
    </Box>
  )
}
