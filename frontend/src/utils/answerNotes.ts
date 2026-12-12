import type { AnswerMark, AnswerMarkValue } from '@/services/api/ai'

// What AI Chat keeps of a person's marks on answers and of the conversation's summary: the rules the screens share,
// kept apart from the components so they are held by plain tests.

export const NOTE_MAX = 500

// Pressing the mark a person already gave takes it back; pressing the other changes it (the note goes with a change).
export function markAfterPress(current: AnswerMark | undefined, pressed: AnswerMarkValue): AnswerMark | null {
  if (current?.value === pressed) return null
  return { value: pressed, note: '' }
}

// A note belongs to a bad mark: the field shows for it alone, and what is sent is cut at the cap.
export function noteFieldShown(mark: AnswerMark | undefined): boolean {
  return mark?.value === 'down'
}

export function cutNote(text: string): string {
  return text.trim().slice(0, NOTE_MAX)
}

// The divider of the conversation's summary stands above the first message the summary does not cover: the first
// saved message after `uptoMessageId`. Nothing when there is no summary or every message it covers is out of the list
// or none comes after it.
export function summaryDividerBefore(ids: ReadonlyArray<number | undefined>, uptoMessageId: number | null | undefined): number | null {
  if (!uptoMessageId || uptoMessageId <= 0) return null
  const first = ids.findIndex((id) => typeof id === 'number' && id > uptoMessageId)
  if (first <= 0) return null
  // the divider belongs between two messages the summary and the window both have in the list
  return ids.slice(0, first).some((id) => typeof id === 'number' && id <= uptoMessageId) ? first : null
}
