import { Badge } from '@/components/ui/Badge'
import type { Tone } from '@/components/ui/badgeTone'
import type { AppStatus } from '@/services/api'

import { statusWord, type Tr } from './applicationRows'

const TONE: Partial<Record<AppStatus, Tone>> = { error: 'critical', warning: 'warning', healthy: 'positive' }

/** The status with why: a title for a pointer and the same words for a screen reader, so that each "–" is told apart. */
export function AppStatusCell({ status, help, word, tr }: { status: AppStatus | undefined; help: readonly string[]; word?: string; tr: Tr }) {
  const text = help.join(' ')
  const tone = status ? TONE[status] : undefined
  return (
    <span data-testid="application-status" data-status={status} title={text || undefined}>
      {tone ? <Badge tone={tone}>{statusWord(status, tr)}</Badge> : <span aria-hidden className="text-fg-neutral-muted">{word ? `– ${word}` : '–'}</span>}
      {text && <span className="sr-only">{text}</span>}
    </span>
  )
}
