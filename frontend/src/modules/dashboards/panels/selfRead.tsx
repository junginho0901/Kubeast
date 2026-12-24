import type { ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'

/** A line in the place of a list: why nothing is listed and, when there is one, what to do (a failure in red, the rest quiet). */
export function SelfNote({ tone, text, testId, children }: { tone: 'failed' | 'quiet'; text: string; testId: string; children?: ReactNode }) {
  return (
    <div className={`state h-full min-h-0 gap-2 overflow-auto px-2 py-1 text-xs ${tone === 'failed' ? 'state-error' : ''}`} data-testid="panel-notice">
      <p className="flex items-start gap-1.5 [overflow-wrap:anywhere]" data-testid={testId}>
        {tone === 'failed' && <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
        {text}
      </p>
      {children}
    </div>
  )
}
