import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
import { Field } from './edit/fields'
import { inputClass } from './edit/formText'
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
    <ModalFrame
      size="sm"
      title={t('dashboards.panelTime.title', { title })}
      onClose={onClose}
      testId="panel-time-dialog"
      footer={(
        <>
          <button type="button" className={modalButton.cancel} onClick={() => onApply(null)} data-testid="panel-time-reset">{t('dashboards.panelTime.reset')}</button>
          <button type="button" className={modalButton.cancel} onClick={onClose}>{t('common.cancel', { defaultValue: 'Cancel' })}</button>
          <button type="button" className={modalButton.primary} disabled={!!problems.timeFrom || !!problems.timeShift} onClick={() => onApply({ timeFrom: timeFrom.trim(), timeShift: timeShift.trim() })} data-testid="panel-time-apply">{t('dashboards.panelTime.apply')}</button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs text-slate-400">{t('dashboards.panelTime.note')}</p>
        <Field label={t('dashboards.panelTime.timeFrom')} {...(problems.timeFrom ? { problem: t(problems.timeFrom) } : {})}>
          {(ids) => <input {...ids} className={inputClass} value={timeFrom} placeholder="1h" onChange={(e) => setTimeFrom(e.target.value)} data-testid="panel-time-from" />}
        </Field>
        <Field label={t('dashboards.panelTime.timeShift')} {...(problems.timeShift ? { problem: t(problems.timeShift) } : {})}>
          {(ids) => <input {...ids} className={inputClass} value={timeShift} placeholder="1d" onChange={(e) => setTimeShift(e.target.value)} data-testid="panel-time-shift" />}
        </Field>
      </div>
    </ModalFrame>
  )
}
