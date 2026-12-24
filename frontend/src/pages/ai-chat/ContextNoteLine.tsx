import type { TFunction } from 'i18next'

import type { ContextNote } from '@/services/chatStreamManager'

import { contextNoteLines } from './contextNoteLines'

// Above the input: the share of the model's context the last call took and a line when the turn made a summary.
export function ContextNoteLine({ note, t }: { note?: ContextNote | null; t: TFunction }) {
  const { meter, compacted } = contextNoteLines(t, note)
  if (!meter && !compacted) return null
  return (
    <div className="px-6 pb-1 text-t1 text-fg-neutral-muted" data-testid="chat-context-note">
      {compacted && <p data-testid="chat-context-compacted">{compacted}</p>}
      {meter && (
        <p title={meter.title} data-testid="chat-context-meter" data-pct={meter.pct} className={meter.pct >= 90 ? 'text-fg-warning' : undefined}>
          {meter.text}
        </p>
      )}
    </div>
  )
}
