import { useQuery } from '@tanstack/react-query'

import { aiApi, type AnswerNotes } from '@/services/api/ai'

export const answerNotesKey = (sessionId: string) => ['ai-answer-notes', sessionId] as const

// The caller's marks on a saved conversation's answers and where its summary ends, read when the conversation is
// opened (and again when a turn ends: the screen invalidates this key). A failed read leaves the buttons unmarked and
// the divider out; nothing else on screen waits for it.
export function useAnswerNotes(sessionId: string | null | undefined) {
  return useQuery<AnswerNotes>({
    queryKey: answerNotesKey(sessionId ?? ''),
    queryFn: () => aiApi.getAnswerNotes(sessionId!),
    enabled: !!sessionId && !sessionId.startsWith('temp:'),
    staleTime: 60_000,
    retry: false,
  })
}
