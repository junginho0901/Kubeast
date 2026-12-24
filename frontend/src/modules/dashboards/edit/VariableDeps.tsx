import { useTranslation } from 'react-i18next'
import { ArrowRight } from '@/components/ui/icons'
import { Card } from '@/components/ui/Card'

import type { Variable } from '../model'
import { variableDependencies } from './variableDependencies'

// The dependency picture of the variables tab: each variable that reads others, in the order they are worked out, with the
// ones it reads defined after it marked (they are not yet worked out when it is). Nothing is read from a store.
export default function VariableDeps({ variables }: { variables: Variable[] }) {
  const { t } = useTranslation()
  const deps = variableDependencies(variables).filter((d) => d.reads.length > 0)
  if (deps.length === 0) return null
  return (
    <Card as="section" padding="sm" aria-label={t('dashboards.edit.variables.deps')} data-testid="variable-deps">
      <h3 className="mb-2 text-subsection-title text-fg-neutral">{t('dashboards.edit.variables.deps')}</h3>
      <ul className="flex flex-col gap-1 text-xs text-fg-neutral">
        {deps.map((d) => (
          <li key={d.name} className="flex flex-wrap items-center gap-1.5" style={{ paddingLeft: `${d.level * 16}px` }} data-testid="variable-dep" data-name={d.name} data-level={d.level} data-late={d.late.join(',') || undefined}>
            {d.reads.map((r, i) => (
              <span key={r} className="flex items-center gap-1.5">
                {i > 0 && <span aria-hidden>,</span>}
                <span className={`font-mono ${d.late.includes(r) ? 'text-fg-warning-contrast' : ''}`}>{r}</span>
              </span>
            ))}
            <ArrowRight aria-hidden className="h-3.5 w-3.5 text-fg-neutral-muted" />
            <span className="font-mono">{d.name}</span>
            {d.late.length > 0 && <span className="text-fg-warning-contrast" data-testid="variable-dep-late">{t('dashboards.edit.variables.depsLate', { names: d.late.join(', '), name: d.name })}</span>}
          </li>
        ))}
      </ul>
    </Card>
  )
}
