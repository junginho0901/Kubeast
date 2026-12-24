import { Callout } from '@/components/ui/Callout'
import type { Problem } from '../model'

// The editor's form parts: ui/Field, and the service's problems with a document. The problem words are in formText.ts.

export { Field, type FieldIds } from '@/components/ui/Field'

/** The service's problems with a document, each at its path, as it wrote them. */
export function ServiceProblems({ problems, title, testId = 'service-problems' }: { problems: Problem[]; title: string; testId?: string }) {
  return (
    <Callout role="alert" tone="critical" className="text-xs" data-testid={testId}>
      <p className="font-medium text-fg-critical">{title}</p>
      <ul className="mt-1 list-disc pl-5 text-fg-neutral">
        {problems.map((p, i) => (
          <li key={`${p.path}-${i}`} className="[overflow-wrap:anywhere]"><code className="font-mono text-fg-neutral">{p.path || '-'}</code>: {p.message}</li>
        ))}
      </ul>
    </Callout>
  )
}
