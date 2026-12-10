import type { TFunction } from 'i18next'

import type { ContextNote } from '@/services/chatStreamManager'
import { contextPercent } from '@/utils/turnUsage'

// Under the answer's turn, above the input: how full the model's context was at the last call, and, when the turn
// folded older messages into the summary, that it did. The server sends only what it knows (a setting with no context
// size sends no share), so a missing part is drawn as nothing. Display only: the model's input is not this.
export function contextNoteLines(t: TFunction, note?: ContextNote | null): { meter: { text: string; title: string; pct: number } | null; compacted: string | null } {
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
  }
}

export function ContextNoteLine({ note, t }: { note?: ContextNote | null; t: TFunction }) {
  const { meter, compacted } = contextNoteLines(t, note)
  if (!meter && !compacted) return null
  return (
    <div className="px-6 pb-1 text-[11px] text-slate-400" data-testid="chat-context-note">
      {compacted && <p data-testid="chat-context-compacted">{compacted}</p>}
      {meter && (
        <p title={meter.title} data-testid="chat-context-meter" data-pct={meter.pct} className={meter.pct >= 90 ? 'text-amber-400' : undefined}>
          {meter.text}
        </p>
      )}
    </div>
  )
}
