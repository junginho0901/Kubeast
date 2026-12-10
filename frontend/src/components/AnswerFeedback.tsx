import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ThumbsDown, ThumbsUp } from 'lucide-react'

import { ActionFailure } from '@/components/ActionFailure'
import { useAnswerNotes, answerNotesKey } from '@/hooks/useAnswerNotes'
import { aiApi, type AnswerMark, type AnswerMarkValue, type AnswerNotes } from '@/services/api/ai'
import { NOTE_MAX, cutNote, markAfterPress, noteFieldShown } from '@/utils/answerNotes'

// Good and bad marks under a saved answer, in AI Chat and the floating chat. One mark for each answer and person,
// changed or taken back by pressing again; a bad mark takes a note. The mark is kept for the operator's usage screen
// and is never sent to a model. A conversation that is not saved yet, or an answer still coming, has no buttons.
export function AnswerFeedback({ sessionId, messageId }: { sessionId: string; messageId: number }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data } = useAnswerNotes(sessionId)
  const current: AnswerMark | undefined = data?.marks[String(messageId)]
  const [draft, setDraft] = useState<string | null>(null)

  const keep = (next: AnswerMark | null) => {
    queryClient.setQueryData<AnswerNotes>(answerNotesKey(sessionId), (old) => {
      const marks = { ...(old?.marks ?? {}) }
      if (next) marks[String(messageId)] = next
      else delete marks[String(messageId)]
      return { marks, summary: old?.summary ?? null }
    })
  }
  const save = useMutation({
    mutationFn: async (next: AnswerMark | null) => {
      if (next) await aiApi.markAnswer(sessionId, messageId, next.value, next.note)
      else await aiApi.unmarkAnswer(sessionId, messageId)
      return next
    },
    onSuccess: (next) => keep(next),
  })

  const press = (value: AnswerMarkValue) => {
    setDraft(null)
    save.mutate(markAfterPress(current, value))
  }
  const sendNote = () => {
    if (draft === null) return
    save.mutate({ value: 'down', note: cutNote(draft) }, { onSuccess: () => setDraft(null) })
  }

  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="answer-feedback">
      <button
        type="button"
        onClick={() => press('up')}
        disabled={save.isPending}
        aria-pressed={current?.value === 'up'}
        aria-label={t('aiChat.feedback.good', 'Good answer')}
        title={t('aiChat.feedback.good', 'Good answer')}
        data-testid="answer-feedback-up"
        className={`btn-row flex items-center px-2 py-1 text-xs ${current?.value === 'up' ? 'text-emerald-400' : ''}`}
      >
        <ThumbsUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={() => press('down')}
        disabled={save.isPending}
        aria-pressed={current?.value === 'down'}
        aria-label={t('aiChat.feedback.bad', 'Bad answer')}
        title={t('aiChat.feedback.bad', 'Bad answer')}
        data-testid="answer-feedback-down"
        className={`btn-row flex items-center px-2 py-1 text-xs ${current?.value === 'down' ? 'text-red-400' : ''}`}
      >
        <ThumbsDown className="h-3.5 w-3.5" />
      </button>
      {noteFieldShown(current) && draft === null && (
        <button type="button" onClick={() => setDraft(current?.note ?? '')} className="btn-row px-2 py-1 text-xs" data-testid="answer-feedback-note-open">
          {current?.note ? t('aiChat.feedback.editNote', 'Edit note') : t('aiChat.feedback.addNote', 'Add a note')}
        </button>
      )}
      {draft !== null && (
        <span className="flex w-full items-center gap-1">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, NOTE_MAX))}
            maxLength={NOTE_MAX}
            aria-label={t('aiChat.feedback.noteLabel', 'What was wrong with the answer (optional)')}
            placeholder={t('aiChat.feedback.notePlaceholder', 'What was wrong? (optional)')}
            data-testid="answer-feedback-note"
            className="min-w-0 flex-1 rounded-lg border border-hairline bg-slate-900 px-2 py-1 text-xs text-ink"
          />
          <button type="button" onClick={sendNote} disabled={save.isPending} className="btn-row px-2 py-1 text-xs" data-testid="answer-feedback-note-save">
            {t('aiChat.feedback.saveNote', 'Save note')}
          </button>
          <button type="button" onClick={() => setDraft(null)} className="btn-row px-2 py-1 text-xs">
            {t('common.cancel', 'Cancel')}
          </button>
        </span>
      )}
      <ActionFailure error={save.error} action="save" testId="answer-feedback-failed" className="w-full text-xs" />
    </div>
  )
}
