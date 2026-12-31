import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { DateTextInput } from '@/components/ui/DateTextInput'
import { TextField } from '@/components/ui/TextField'
import { handAnnotationsApi, isoOfLocalInput, localInputValue, noteProblem, NOTE_MAX_CHARS, type HandAnnotation } from './handAnnotations'
import { errorText } from './variableState'

/** One note's line while it is edited: its text and times. The panel and the tags are sent back as they are. */
export default function NoteEdit({ dashboardId, note, timezone, onDone, onCancel }: { dashboardId: string; note: HandAnnotation; timezone: string; onDone: () => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState(note.text)
  // an untouched time is sent as the note holds it: the field's text is cut to the minute
  const [typedTime, setTime] = useState<string | null>(null)
  const [typedEnd, setEnd] = useState<string | null>(null)
  const time = typedTime ?? localInputValue(Date.parse(note.time), timezone)
  const end = typedEnd ?? (note.time_end ? localInputValue(Date.parse(note.time_end), timezone) : '')
  const timeIso = typedTime === null ? note.time : isoOfLocalInput(typedTime, timezone)
  const endIso = typedEnd === null ? note.time_end ?? '' : typedEnd.trim() === '' ? '' : isoOfLocalInput(typedEnd, timezone) || 'invalid'
  const problem = noteProblem(text, timeIso, endIso)
  const save = useMutation({
    mutationFn: () => handAnnotationsApi.update(dashboardId, note.id, {
      text: text.trim(), time: timeIso, ...(endIso ? { time_end: endIso } : {}), ...(note.panel ? { panel: note.panel } : {}), tags: note.tags,
    }),
    onSuccess: onDone,
  })
  return (
    <form
      className="flex w-full flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (problem === null && !save.isPending) save.mutate()
      }}
      data-testid="dashboard-note-edit-form"
    >
      <TextField size="small" aria-label={t('dashboards.notes.text')} value={text} onChange={(e) => setText(e.target.value)} maxLength={NOTE_MAX_CHARS} className="w-80 max-w-full" data-testid="dashboard-note-edit-text" />
      <DateTextInput id={`note-time-${note.id}`} withTime value={time} onChange={setTime} className="h-9" ariaLabel={t('dashboards.notes.time')} ariaInvalid={problem === 'time'} testId="dashboard-note-edit-time" />
      <DateTextInput id={`note-end-${note.id}`} withTime edge="end" value={end} onChange={setEnd} className="h-9" ariaLabel={t('dashboards.notes.timeEnd')} ariaInvalid={problem === 'timeEnd'} testId="dashboard-note-edit-end" />
      <ActionButton type="submit" variant="brandSolid" size="xsmall" loading={save.isPending} disabled={problem !== null || save.isPending} data-testid="dashboard-note-edit-save">
        {t('dashboards.notes.editSave')}
      </ActionButton>
      <ActionButton size="xsmall" onClick={onCancel} data-testid="dashboard-note-edit-cancel">{t('dashboards.notes.editCancel')}</ActionButton>
      {save.isError && <span role="alert" className="text-fg-critical">{t('dashboards.notes.editFailed', { reason: errorText(save.error) })}</span>}
    </form>
  )
}
