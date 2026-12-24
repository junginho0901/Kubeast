import { useState } from 'react'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/ui/Dialog'
import { ActionButton } from '@/components/ui/ActionButton'
import { panelTimeProblem, type PanelTimeOver } from './timeKeys'

interface Props {
  title: string
  // what the panel is drawn with now (the dashboard's own where it names none)
  value: PanelTimeOver
  onApply: (over: PanelTimeOver | null) => void
  onClose: () => void
}

// The panel menu's Time settings: a relative time and a shift for this panel, for the person looking. Kept nowhere: the dashboard is not changed.
export default function PanelTimeDialog({ title, value, onApply, onClose }: Props) {
  const { t } = useTranslation()
  const [timeFrom, setTimeFrom] = useState(value.timeFrom ?? '')
  const [timeShift, setTimeShift] = useState(value.timeShift ?? '')
  const problems = panelTimeProblem({ timeFrom, timeShift })
  return (
    <Dialog
      size="sm"
      title={t('dashboards.panelTime.title', { title })}
      onClose={onClose}
      testId="panel-time-dialog"
      footer={(
        <>
          <ActionButton size="small" className="hit-area-40" onClick={() => onApply(null)} data-testid="panel-time-reset">{t('dashboards.panelTime.reset')}</ActionButton>
          <ActionButton size="small" className="hit-area-40" onClick={onClose}>{t('common.cancel', { defaultValue: 'Cancel' })}</ActionButton>
          <ActionButton variant="brandSolid" size="small" disabled={!!problems.timeFrom || !!problems.timeShift} onClick={() => onApply({ timeFrom: timeFrom.trim(), timeShift: timeShift.trim() })} data-testid="panel-time-apply">{t('dashboards.panelTime.apply')}</ActionButton>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs text-fg-neutral-muted">{t('dashboards.panelTime.note')}</p>
        <Field label={t('dashboards.panelTime.timeFrom')} {...(problems.timeFrom ? { problem: t(problems.timeFrom) } : {})}>
          {(ids) => <TextField {...ids} className="w-full min-w-0" value={timeFrom} placeholder="1h" onChange={(e) => setTimeFrom(e.target.value)} data-testid="panel-time-from" />}
        </Field>
        <Field label={t('dashboards.panelTime.timeShift')} {...(problems.timeShift ? { problem: t(problems.timeShift) } : {})}>
          {(ids) => <TextField {...ids} className="w-full min-w-0" value={timeShift} placeholder="1d" onChange={(e) => setTimeShift(e.target.value)} data-testid="panel-time-shift" />}
        </Field>
      </div>
    </Dialog>
  )
}
