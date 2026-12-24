import type { ReactNode } from 'react'
import { ResultSection } from '@/components/ui/ResultSection'
import { CircleAlert } from '@/components/ui/icons'

/** A line in the place of a list: why nothing is listed and, when there is one, what to do (a failure in red, the rest quiet). */
export function SelfNote({ tone, text, testId, children }: { tone: 'failed' | 'quiet'; text: string; testId: string; children?: ReactNode }) {
  // role stays unset: a failed line in a panel is not announced as an alert
  return (
    <ResultSection size="small"
      tone={tone === 'failed' ? 'critical' : 'neutral'}
      role={undefined}
      className="h-full min-h-0 gap-2 overflow-auto px-2 py-1 text-xs"
      data-testid="panel-notice"
      title={
        <span className={`flex items-start gap-1.5 text-xs font-normal [overflow-wrap:anywhere] ${tone === 'failed' ? 'text-fg-critical' : 'text-fg-neutral-muted'}`} data-testid={testId}>
          {tone === 'failed' && <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          {text}
        </span>
      }
    >
      {children}
    </ResultSection>
  )
}
