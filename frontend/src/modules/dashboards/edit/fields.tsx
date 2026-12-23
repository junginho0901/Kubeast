import { useId, type ReactNode } from 'react'

import type { Problem } from '../model'

// The editor's form parts: a labelled field whose problem is said under it and read with it (aria-describedby,
// aria-invalid), and the service's problems with a document. The classes and problem words are in formText.ts.

export interface FieldIds {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
}

export function Field({ label, problem, hint, children, className = '' }: { label: ReactNode; problem?: string; hint?: ReactNode; children: (ids: FieldIds) => ReactNode; className?: string }) {
  const id = useId()
  const hintId = `${id}-hint`
  const problemId = `${id}-problem`
  const describedBy = [hint ? hintId : '', problem ? problemId : ''].filter(Boolean).join(' ') || undefined
  return (
    <div className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <label htmlFor={id} className="text-xs font-semibold text-ink">{label}</label>
      {children({ id, 'aria-describedby': describedBy, ...(problem ? { 'aria-invalid': true as const } : {}) })}
      {hint && <p id={hintId} className="text-xs text-slate-400">{hint}</p>}
      {problem && <p id={problemId} className="text-xs text-notice-text-failed" data-testid="field-problem">{problem}</p>}
    </div>
  )
}

/** The service's problems with a document, each at its path, as it wrote them. */
export function ServiceProblems({ problems, title, testId = 'service-problems' }: { problems: Problem[]; title: string; testId?: string }) {
  return (
    <div role="alert" className="rounded-lg border border-hairline bg-slate-800 px-3 py-2 text-xs" data-testid={testId}>
      <p className="font-medium text-notice-text-failed">{title}</p>
      <ul className="mt-1 list-disc pl-5 text-ink">
        {problems.map((p, i) => (
          <li key={`${p.path}-${i}`} className="[overflow-wrap:anywhere]"><code className="font-mono text-ink">{p.path || '-'}</code>: {p.message}</li>
        ))}
      </ul>
    </div>
  )
}
