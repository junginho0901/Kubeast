import { useContext, useEffect, useState } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { StickyNote } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'

import { DateTextInput } from '@/components/ui/DateTextInput'
import { ConfirmContext } from '@/services/confirm'
import AskNote from './ai/AskNote'
import NoteEdit from './NoteEdit'
import { annotationNote } from './ai/notes'
import type { AnnotationMark } from './annotations'
import { formatTime, zoneLabel } from './zoneTime'
import { handAnnotationsApi, isoOfLocalInput, localInputValue, noteProblem, notesKey, notesRange, NOTE_MAX_CHARS } from './handAnnotations'
import { errorText } from './variableState'
import { keepSameRead } from '@/utils/keepSameRead'
import { refusedViewOnlyBy } from './writes'
import { failedNotice, useScreenNotice } from './screenNotices'
import { Avatar } from '@/components/ui/Avatar'
import { headClass } from './toolbarSizes'

/** The status of a failed read: dashboards-service answers 404 for a build or a dashboard without notes and 403 for a refused read. */
const statusOf = (err: unknown): number | undefined => (err as { response?: { status?: number } } | null)?.response?.status

/**
 * The notes people left on this dashboard's time axis, in the time range shown, with a form to add one and a button to
 * remove one for a person who may change the dashboard. It draws nothing where the service serves no notes (404) or
 * refuses the read (403), and nothing for a person who cannot add a note when there is none to read.
 */
export default function NotesBar({ dashboardId, fromMs, toMs, mayWrite, mayEdit = false, defaultOpen = false, marks = [], live = true, onTyping, timezone = '' }: { dashboardId: string; fromMs: number; toMs: number; mayWrite: boolean; mayEdit?: boolean; defaultOpen?: boolean; marks?: AnnotationMark[]; live?: boolean; onTyping?: (typed: boolean) => void; timezone?: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const confirm = useContext(ConfirmContext) ?? (() => Promise.resolve(false))
  const [open, setOpen] = useState(defaultOpen)
  const [text, setText] = useState('')
  // untyped, the field says the moment the box was made, in the zone the dashboard draws
  const [madeAt] = useState(() => Date.now())
  const [typedTime, setTime] = useState<string | null>(null)
  const time = typedTime ?? localInputValue(madeAt, timezone)
  // an optional end: a note with one is a range, drawn as a band
  const [end, setEnd] = useState('')
  const [failure, setFailure] = useState('')
  // the id of the note being edited in its own line
  const [editing, setEditing] = useState('')
  // the range is read in whole minutes, so the page's clock ticking does not ask again each second
  const { from, to } = notesRange(fromMs, toMs)
  const key = notesKey(dashboardId, from, to)
  const read = useQuery({
    queryKey: key,
    // the range moving keeps the lines drawn, so a note being edited keeps what was typed
    placeholderData: keepSameRead(key, [3, 4]),
    queryFn: ({ signal }) => handAnnotationsApi.list(dashboardId, from, to, signal),
    enabled: from > 0 && to > from,
    staleTime: 30_000,
    refetchInterval: live ? 60_000 : false,
    refetchIntervalInBackground: false,
    retry: false,
  })
  // while a note is typed the page keeps the version it has, so a save read meanwhile does not take the text;
  // a closed note box holds nothing, and neither does an edit whose note is listed no more
  const typed = open && (text !== '' || (editing !== '' && (read.data?.annotations.some((n) => n.id === editing) ?? false)))
  useEffect(() => {
    onTyping?.(typed)
    return () => onTyping?.(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- told when the text starts and ends
  }, [typed])
  const reload = () => queryClient.invalidateQueries({ queryKey: ['dashboards', 'notes', dashboardId] })
  // an untouched field sends the moment it was filled with: its text can name two moments where the clocks go back
  const timeIso = typedTime === null ? new Date(Math.floor(madeAt / 60_000) * 60_000).toISOString() : isoOfLocalInput(typedTime, timezone)
  // "view only" turned on while the screen was open: said in the console's words, and the dashboard is read again
  const refusal = (err: unknown) => {
    if (!refusedViewOnlyBy(err)) return errorText(err)
    void queryClient.invalidateQueries({ queryKey: ['dashboards', 'one', dashboardId] })
    return t('dashboards.viewOnly.ask')
  }
  const add = useMutation({
    mutationFn: () => handAnnotationsApi.create(dashboardId, { text: text.trim(), time: timeIso, ...(end.trim() !== '' ? { time_end: isoOfLocalInput(end, timezone) } : {}) }),
    onSuccess: () => {
      setText('')
      setEnd('')
      setFailure('')
      void reload()
    },
    onError: (err) => setFailure(t('dashboards.notes.addFailed', { reason: refusal(err) })),
  })
  const remove = useMutation({
    mutationFn: (id: string) => handAnnotationsApi.remove(dashboardId, id),
    onSuccess: () => {
      setFailure('')
      void reload()
    },
    onError: (err) => setFailure(t('dashboards.notes.removeFailed', { reason: refusal(err) })),
  })

  const status = statusOf(read.error)
  // a read that failed (not the quiet 403 and 404) and a note that was not saved or removed are told with the dashboard
  useScreenNotice('notes', read.isError && status !== 404 && status !== 403 ? { read: failedNotice(read.error) } : failure ? { action_failed: failure } : null)
  if (read.isError && (status === 404 || status === 403)) return null
  const notes = read.data?.annotations ?? []
  if (!read.isError && read.data && notes.length === 0 && !mayWrite && !failure) return null
  if (!read.isError && !read.data) return null

  // an end typed but naming no time is an invalid end, never no end
  const endIso = end.trim() === '' ? '' : isoOfLocalInput(end, timezone) || 'invalid'
  const problem = noteProblem(text, timeIso, endIso)
  // why the times cannot be taken shows before the note's text is written too
  const timeProblem = noteProblem('x', timeIso, endIso)
  // a time of the right form that the zone's clocks skip is said as that, not as a wrong form
  const wellFormed = (value: string) => isoOfLocalInput(value, 'utc') !== ''
  const skipped = (value: string) => wellFormed(value) && isoOfLocalInput(value, timezone) === ''
  const timeSkipped = typedTime !== null && skipped(typedTime)
  const endSkipped = skipped(end)
  const zoneText = zoneLabel(timezone, Date.parse(timeIso) || madeAt, t('dashboards.view.zoneBrowser'))
  const submit = () => {
    if (problem === null && !add.isPending) add.mutate()
  }
  const ask = async (id: string) => {
    if (await confirm({ title: t('dashboards.notes.removeTitle'), message: t('dashboards.notes.removeMessage'), confirmLabel: t('dashboards.notes.removeConfirm'), danger: true })) remove.mutate(id)
  }

  return (
    <>
      <span role="group" aria-label={t('dashboards.notes.region')} className="flex items-center" data-testid="dashboard-notes">
        <ActionButton
          size="small"
          className={headClass}
          aria-expanded={open}
          title={open ? t('dashboards.notes.close') : t('dashboards.notes.open')}
          onClick={() => setOpen((v) => !v)}
          data-testid="dashboard-notes-toggle"
        >
          <StickyNote aria-hidden className="h-3.5 w-3.5" />
          {t('dashboards.notes.title')}{notes.length > 0 ? ` ${notes.length}` : ''}
          <span className="sr-only" data-testid="dashboard-notes-count">{notes.length > 0 ? t('dashboards.notes.count', { count: notes.length }) : t('dashboards.notes.none')}</span>
        </ActionButton>
      </span>
      {(open || read.isError) && <div className="order-last flex w-full flex-col gap-2">
      {read.isError && <p className="text-xs text-fg-critical" data-testid="dashboard-notes-failed">{t('dashboards.notes.readFailed', { reason: errorText(read.error) })}</p>}
      {open && (
        <Card padding="sm" className="flex flex-col gap-2" data-testid="dashboard-notes-panel">
          {read.data?.more && <p className="text-xs text-fg-warning-contrast" data-testid="dashboard-notes-more">{t('dashboards.notes.more')}</p>}
          {notes.length > 0 && (
            <ul className="flex flex-col gap-1" data-testid="dashboard-notes-list">
              {notes.map((n) => (
                <li key={n.id} className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral" data-testid="dashboard-note">
                  {mayEdit && editing === n.id ? (
                    <NoteEdit dashboardId={dashboardId} note={n} timezone={timezone} onDone={() => { setEditing(''); void reload() }} onCancel={() => setEditing('')} />
                  ) : <>
                  <time dateTime={n.time} className="text-fg-neutral-muted">{formatTime(Date.parse(n.time), timezone)}{n.time_end ? ` – ${formatTime(Date.parse(n.time_end), timezone)}` : ''}</time>
                  <span className="min-w-0 break-words">{n.text}</span>
                  <span className="inline-flex items-center gap-1 text-fg-neutral-muted"><Avatar size={20} />{t('dashboards.notes.by', { author: n.author_user_id })}</span>
                  {n.updated_by_user_id && n.updated_at && <span className="text-fg-neutral-muted" data-testid="dashboard-note-edited">{t('dashboards.notes.edited', { author: n.updated_by_user_id, time: formatTime(Date.parse(n.updated_at), timezone) })}</span>}
                  {mayEdit && (
                    <ActionButton
                      size="xsmall"
                      aria-label={t('dashboards.notes.editLabel', { text: n.text })}
                      disabled={remove.isPending}
                      onClick={() => setEditing(n.id)}
                      data-testid="dashboard-note-edit"
                    >
                      {t('dashboards.notes.edit')}
                    </ActionButton>
                  )}
                  {mayWrite && (
                    <ActionButton
                      size="xsmall"
                      variant="criticalWeak"
                      aria-label={t('dashboards.notes.removeLabel', { text: n.text })}
                      disabled={remove.isPending}
                      onClick={() => void ask(n.id)}
                      data-testid="dashboard-note-remove"
                    >
                      {t('dashboards.notes.remove')}
                    </ActionButton>
                  )}
                  </>}
                </li>
              ))}
            </ul>
          )}
          {mayWrite && (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                submit()
              }}
              data-testid="dashboard-note-form"
            >
              <Field label={t('dashboards.notes.text')}>
                {(ids) => (
                  <TextField
                    {...ids}
                    size="small"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    maxLength={NOTE_MAX_CHARS}
                    placeholder={t('dashboards.notes.textHint', { max: NOTE_MAX_CHARS })}
                    className="w-80 max-w-full"
                    data-testid="dashboard-note-text"
                  />
                )}
              </Field>
              <Field label={t('dashboards.notes.time')}>
                {(ids) => <DateTextInput id={ids.id} withTime value={time} onChange={setTime} className="h-9" ariaLabel={t('dashboards.notes.time')} ariaDescribedBy="dashboard-note-zone" check={wellFormed} ariaInvalid={timeSkipped} testId="dashboard-note-time" />}
              </Field>
              <Field label={t('dashboards.notes.timeEnd')}>
                {(ids) => <DateTextInput id={ids.id} withTime edge="end" value={end} onChange={setEnd} className="h-9" ariaLabel={t('dashboards.notes.timeEnd')} ariaDescribedBy="dashboard-note-zone" check={wellFormed} ariaInvalid={endSkipped} testId="dashboard-note-end" />}
              </Field>
              <span id="dashboard-note-zone" className="flex h-9 items-center text-xs text-fg-neutral-muted" data-testid="dashboard-note-zone">{zoneText}</span>
              <ActionButton type="submit" variant="brandSolid" size="small" loading={add.isPending} disabled={problem !== null || add.isPending} data-testid="dashboard-note-add">
                {t('dashboards.notes.add')}
              </ActionButton>
              <AskNote
                request={() => ({ task: 'suggest_annotation', note: annotationNote(marks, { fromMs, toMs }) })}
                label={t('dashboards.ai.cells.suggestNote')}
                testId="dashboard-note-ai"
                disabled={marks.length === 0}
                onUse={(s) => setText(s.split('\n')[0].slice(0, NOTE_MAX_CHARS))}
              />
              {(timeSkipped || endSkipped) && <span className="text-xs text-fg-warning-contrast" data-testid="dashboard-note-time-skipped">{t('dashboards.notes.timeSkipped', { zone: zoneText })}</span>}
              {timeProblem === 'time' && !timeSkipped && <span className="text-xs text-fg-warning-contrast">{t('dashboards.notes.timeInvalid')}</span>}
              {timeProblem === 'timeEnd' && !endSkipped && <span className="text-xs text-fg-warning-contrast" data-testid="dashboard-note-end-invalid">{t(end.trim() !== '' && !wellFormed(end) ? 'dashboards.notes.timeEndFormat' : 'dashboards.notes.timeEndInvalid')}</span>}
            </form>
          )}
          {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="dashboard-notes-error">{failure}</p>}
        </Card>
      )}
      </div>}
    </>
  )
}
