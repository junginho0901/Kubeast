import type { TFunction } from 'i18next'

import type { ContextNote } from '@/services/chatStreamManager'
import { contextPercent } from '@/utils/turnUsage'

// The words of the context line above the input: how full the model's context was at the last call, and, when the turn
// folded older messages into the summary, that it did. The server sends only what it knows (a setting with no context
// size sends no share), so a missing part is nothing. Display only: the model's input is not this.
export function contextNoteLines(t: TFunction, note?: ContextNote | null): { meter: { text: string; title: string; pct: number } | null; compacted: string | null; omitted?: string } {
  const pct = contextPercent(note?.used_tokens, note?.limit_tokens)
  return {
    meter: pct === null ? null : {
      pct,
      text: t('aiChat.context.meter', { pct }),
      title: t('aiChat.context.meterTitle', { used: note!.used_tokens!.toLocaleString(), limit: note!.limit_tokens!.toLocaleString() }),
    },
    compacted: note?.summary
      ? t('aiChat.context.compacted', { count: note.summary.folded_messages, notes: note.summary.notes }) +
        (note.summary.merged ? ` ${t('aiChat.context.merged')}` : '')
      : null,
    ...(note?.omitted ? { omitted: t('aiChat.context.omitted') } : {}),
  }
}
