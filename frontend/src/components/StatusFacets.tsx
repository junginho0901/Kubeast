import { useTranslation } from 'react-i18next'

import type { GitopsStage } from '@/services/api'
import { Chip } from '@/components/ui/Chip'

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
  ok: 'bg-fg-positive',
  warning: 'bg-fg-warning',
  critical: 'bg-fg-critical',
  unknown: 'bg-bg-neutral-solid',
}

// One row of status chips: a light, the status in words and how many objects it holds among those the other filters leave.
// A chip is a toggle (the colour alone says nothing: the stage is also its title), a status with none is dimmed, and a
// status the server could not rate (unknown) is its own grey, never the colour of ok.
export function StatusFacets({ id, label, facets, chosen, onChoose }: Props) {
  const { t } = useTranslation()
  return (
    <div role="group" aria-label={label} data-testid={`facets-${id}`} className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-fg-neutral-muted">{label}</span>
      {facets.map((f) => {
        const on = chosen === f.value
        return (
          <Chip
            key={f.value}
            selected={on}
            data-testid={`facet-${id}-${f.value}`}
            data-stage={f.stage}
            title={t(`statusFacets.stage.${f.stage}`, { defaultValue: f.stage })}
            onClick={() => onChoose(on ? undefined : f.value)}
            className={f.count === 0 && !on ? 'opacity-50' : undefined}
            prefixIcon={<span aria-hidden className={`h-2 w-2 rounded-full ${DOT[f.stage]}`} />}
            count={f.count}
          >
            <span>{f.value}</span>
          </Chip>
        )
      })}
    </div>
  )
}
