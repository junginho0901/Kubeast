import { useTranslation } from 'react-i18next'
import { ArrowRight } from 'lucide-react'

import type { Variable } from '../model'
import { variableDependencies } from './variableDependencies'

// The dependency picture of the variables tab: each variable that reads others, in the order they are worked out, with the
// ones it reads defined after it marked (they are not yet worked out when it is). Nothing is read from a store.
export default function VariableDeps({ variables }: { variables: Variable[] }) {
  const { t } = useTranslation()
  const deps = variableDependencies(variables).filter((d) => d.reads.length > 0)
  if (deps.length === 0) return null
  return (
    <section className="rounded-xl border border-slate-700 bg-slate-800 p-3" aria-label={t('dashboards.edit.variables.deps')} data-testid="variable-deps">
      <h3 className="mb-2 text-sm font-medium text-ink">{t('dashboards.edit.variables.deps')}</h3>
      <ul className="flex flex-col gap-1 text-xs text-ink">
        {deps.map((d) => (
          <li key={d.name} className="flex flex-wrap items-center gap-1.5" style={{ paddingLeft: `${d.level * 16}px` }} data-testid="variable-dep" data-name={d.name} data-level={d.level} data-late={d.late.join(',') || undefined}>
            {d.reads.map((r, i) => (
              <span key={r} className="flex items-center gap-1.5">
                {i > 0 && <span aria-hidden>,</span>}
                <span className={`font-mono ${d.late.includes(r) ? 'text-notice-text-warning' : ''}`}>{r}</span>
              </span>
            ))}
            <ArrowRight aria-hidden className="h-3.5 w-3.5 text-slate-400" />
            <span className="font-mono">{d.name}</span>
            {d.late.length > 0 && <span className="text-notice-text-warning" data-testid="variable-dep-late">{t('dashboards.edit.variables.depsLate', { names: d.late.join(', '), name: d.name })}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}
