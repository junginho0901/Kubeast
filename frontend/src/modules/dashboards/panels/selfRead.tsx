import type { ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'

/** A line in the place of a list: why nothing is listed and, when there is one, what to do (a failure in red, the rest quiet). */
export function SelfNote({ tone, text, testId, children }: { tone: 'failed' | 'quiet'; text: string; testId: string; children?: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col items-start justify-center gap-2" data-testid="panel-notice">
      <p className={`flex items-start gap-1.5 text-xs [overflow-wrap:anywhere] ${tone === 'failed' ? 'text-notice-text-failed' : 'text-slate-400'}`} data-testid={testId}>
        {tone === 'failed' && <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
        {text}
      </p>
      {children}
    </div>
  )
}
