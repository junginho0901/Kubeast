import { useContext, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { StickyNote } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { DateTextInput } from '@/components/DateTextInput'
import { ConfirmContext } from '@/services/confirm'
import AskNote from './ai/AskNote'
import { annotationNote } from './ai/notes'
import type { AnnotationMark } from './annotations'
import { formatTime, zoneLabel } from './zoneTime'
import { handAnnotationsApi, isoOfLocalInput, localInputValue, noteProblem, notesKey, notesRange, NOTE_MAX_CHARS } from './handAnnotations'
import { errorText } from './variableState'
import { failedNotice, useScreenNotice } from './screenNotices'

const field = 'h-8 rounded-lg border border-control bg-slate-700 px-2 text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400'

/** The status of a failed read: dashboards-service answers 404 for a build or a dashboard without notes and 403 for a refused read. */
const statusOf = (err: unknown): number | undefined => (err as { response?: { status?: number } } | null)?.response?.status

/**
 * The notes people left on this dashboard's time axis, in the time range shown, with a form to add one and a button to
 * remove one for a person who may change the dashboard. It draws nothing where the service serves no notes (404) or
 * refuses the read (403), and nothing for a person who cannot add a note when there is none to read.
 */
export default function NotesBar({ dashboardId, fromMs, toMs, mayWrite, defaultOpen = false, marks = [], live = true, onTyping, timezone = '' }: { dashboardId: string; fromMs: number; toMs: number; mayWrite: boolean; defaultOpen?: boolean; marks?: AnnotationMark[]; live?: boolean; onTyping?: (typed: boolean) => void; timezone?: string }) {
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
  // while a note is typed the page keeps the version it has, so a save read meanwhile does not take the text;
  // a closed note box holds nothing
  const typed = open && text !== ''
  useEffect(() => {
    onTyping?.(typed)
    return () => onTyping?.(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- told when the text starts and ends
  }, [typed])
  // the range is read in whole minutes, so the page's clock ticking does not ask again each second
  const { from, to } = notesRange(fromMs, toMs)
  const key = notesKey(dashboardId, from, to)
  const read = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => handAnnotationsApi.list(dashboardId, from, to, signal),
    enabled: from > 0 && to > from,
    staleTime: 30_000,
    refetchInterval: live ? 60_000 : false,
    refetchIntervalInBackground: false,
    retry: false,
  })
  const reload = () => queryClient.invalidateQueries({ queryKey: ['dashboards', 'notes', dashboardId] })
  // an untouched field sends the moment it was filled with: its text can name two moments where the clocks go back
  const timeIso = typedTime === null ? new Date(Math.floor(madeAt / 60_000) * 60_000).toISOString() : isoOfLocalInput(typedTime, timezone)
  const add = useMutation({
    mutationFn: () => handAnnotationsApi.create(dashboardId, { text: text.trim(), time: timeIso, ...(end.trim() !== '' ? { time_end: isoOfLocalInput(end, timezone) } : {}) }),
    onSuccess: () => {
      setText('')
      setEnd('')
      setFailure('')
      void reload()
    },
    onError: (err) => setFailure(t('dashboards.notes.addFailed', { reason: errorText(err) })),
  })
  const remove = useMutation({
    mutationFn: (id: string) => handAnnotationsApi.remove(dashboardId, id),
    onSuccess: () => {
      setFailure('')
      void reload()
    },
    onError: (err) => setFailure(t('dashboards.notes.removeFailed', { reason: errorText(err) })),
  })

  const status = statusOf(read.error)
  // a read that failed (not the quiet 403 and 404) and a note that was not saved or removed are told with the dashboard
  useScreenNotice('notes', read.isError && status !== 404 && status !== 403 ? { read: failedNotice(read.error) } : failure ? { action_failed: failure } : null)
  if (read.isError && (status === 404 || status === 403)) return null
  const notes = read.data?.annotations ?? []
  if (!read.isError && read.data && notes.length === 0 && !mayWrite) return null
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
        <button
          type="button"
          className="btn-row flex items-center gap-1"
          aria-expanded={open}
          title={open ? t('dashboards.notes.close') : t('dashboards.notes.open')}
          onClick={() => setOpen((v) => !v)}
          data-testid="dashboard-notes-toggle"
        >
          <StickyNote aria-hidden className="h-3.5 w-3.5" />
          {t('dashboards.notes.title')}{notes.length > 0 ? ` ${notes.length}` : ''}
          <span className="sr-only" data-testid="dashboard-notes-count">{notes.length > 0 ? t('dashboards.notes.count', { count: notes.length }) : t('dashboards.notes.none')}</span>
        </button>
      </span>
      {(open || read.isError) && <div className="order-last flex w-full flex-col gap-2">
      {read.isError && <p className="text-xs text-notice-text-failed" data-testid="dashboard-notes-failed">{t('dashboards.notes.readFailed', { reason: errorText(read.error) })}</p>}
      {open && (
        <div className="flex flex-col gap-2 rounded-xl border border-control p-3" data-testid="dashboard-notes-panel">
          {read.data?.more && <p className="text-xs text-notice-text-warning" data-testid="dashboard-notes-more">{t('dashboards.notes.more')}</p>}
          {notes.length > 0 && (
            <ul className="flex flex-col gap-1" data-testid="dashboard-notes-list">
              {notes.map((n) => (
                <li key={n.id} className="flex flex-wrap items-center gap-2 text-xs text-ink" data-testid="dashboard-note">
                  <time dateTime={n.time} className="text-slate-400">{formatTime(Date.parse(n.time), timezone)}{n.time_end ? ` – ${formatTime(Date.parse(n.time_end), timezone)}` : ''}</time>
                  <span className="min-w-0 break-words">{n.text}</span>
                  <span className="text-slate-400">{t('dashboards.notes.by', { author: n.author_user_id })}</span>
                  {mayWrite && (
                    <button
                      type="button"
                      className="btn-row-danger"
                      aria-label={t('dashboards.notes.removeLabel', { text: n.text })}
                      disabled={remove.isPending}
                      onClick={() => void ask(n.id)}
                      data-testid="dashboard-note-remove"
                    >
                      {t('dashboards.notes.remove')}
                    </button>
                  )}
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
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                {t('dashboards.notes.text')}
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  maxLength={NOTE_MAX_CHARS}
                  placeholder={t('dashboards.notes.textHint', { max: NOTE_MAX_CHARS })}
                  className={`${field} w-80 max-w-full`}
                  data-testid="dashboard-note-text"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                {t('dashboards.notes.time')}
                <DateTextInput withTime value={time} onChange={setTime} className="h-8 mt-0!" ariaLabel={t('dashboards.notes.time')} ariaDescribedBy="dashboard-note-zone" check={wellFormed} ariaInvalid={timeSkipped} testId="dashboard-note-time" />
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                {t('dashboards.notes.timeEnd')}
                <DateTextInput withTime value={end} onChange={setEnd} className="h-8 mt-0!" ariaLabel={t('dashboards.notes.timeEnd')} ariaDescribedBy="dashboard-note-zone" check={wellFormed} ariaInvalid={endSkipped} testId="dashboard-note-end" />
              </label>
              <span id="dashboard-note-zone" className="flex h-8 items-center text-xs text-slate-400" data-testid="dashboard-note-zone">{zoneText}</span>
              <button type="submit" className="btn btn-primary h-8 px-3 py-0 text-xs" disabled={problem !== null || add.isPending} data-testid="dashboard-note-add">
                {add.isPending ? t('dashboards.notes.adding') : t('dashboards.notes.add')}
              </button>
              <AskNote
                request={() => ({ task: 'suggest_annotation', note: annotationNote(marks, { fromMs, toMs }) })}
                label={t('dashboards.ai.cells.suggestNote')}
                testId="dashboard-note-ai"
                disabled={marks.length === 0}
                onUse={(s) => setText(s.split('\n')[0].slice(0, NOTE_MAX_CHARS))}
              />
              {(timeSkipped || endSkipped) && <span className="text-xs text-notice-text-warning" data-testid="dashboard-note-time-skipped">{t('dashboards.notes.timeSkipped', { zone: zoneText })}</span>}
              {timeProblem === 'time' && !timeSkipped && <span className="text-xs text-notice-text-warning">{t('dashboards.notes.timeInvalid')}</span>}
              {timeProblem === 'timeEnd' && !endSkipped && <span className="text-xs text-notice-text-warning" data-testid="dashboard-note-end-invalid">{t(end.trim() !== '' && !wellFormed(end) ? 'dashboards.notes.timeEndFormat' : 'dashboards.notes.timeEndInvalid')}</span>}
            </form>
          )}
          {failure && <p role="alert" className="text-xs text-notice-text-failed" data-testid="dashboard-notes-error">{failure}</p>}
        </div>
      )}
      </div>}
    </>
  )
}
