import { useTranslation } from 'react-i18next'

import type { GitopsStage } from '@/services/api'

export interface StatusFacet {
  value: string
  count: number
  stage: GitopsStage
}

interface Props {
  /** names the chip row for a screen reader and the tests */
  id: string
  label: string
  facets: StatusFacet[]
  chosen: string | undefined
  onChoose: (value: string | undefined) => void
}

const DOT: Record<GitopsStage, string> = {
  ok: 'bg-green-400',
  warning: 'bg-yellow-400',
  critical: 'bg-red-400',
  unknown: 'bg-slate-400',
}

// One row of status chips: a light, the status in words and how many objects it holds among those the other filters leave.
// A chip is a toggle (the colour alone says nothing: the stage is also its title), a status with none is dimmed, and a
// status the server could not rate (unknown) is its own grey, never the colour of ok.
export function StatusFacets({ id, label, facets, chosen, onChoose }: Props) {
  const { t } = useTranslation()
  return (
    <div role="group" aria-label={label} data-testid={`facets-${id}`} className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-slate-400">{label}</span>
      {facets.map((f) => {
        const on = chosen === f.value
        return (
          <button
            key={f.value}
            type="button"
            aria-pressed={on}
            data-testid={`facet-${id}-${f.value}`}
            data-stage={f.stage}
            title={t(`statusFacets.stage.${f.stage}`, { defaultValue: f.stage })}
            onClick={() => onChoose(on ? undefined : f.value)}
            className={`inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-sm ${on ? 'border-primary-500 bg-slate-700 text-ink' : 'border-slate-700 text-slate-300 hover:bg-slate-800/60'} ${f.count === 0 && !on ? 'opacity-50' : ''}`}
          >
            <span aria-hidden className={`h-2 w-2 rounded-full ${DOT[f.stage]}`} />
            <span>{f.value}</span>
            <span className="font-mono text-xs text-slate-400">{f.count}</span>
          </button>
        )
      })}
    </div>
  )
}
