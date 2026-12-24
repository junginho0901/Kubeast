import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Box } from '@/components/ui/Box'
import { useCluster } from '@/contexts/ClusterContext'
import { failureText } from '@/utils/failureText'
import { formatTime } from '../../zoneTime'
import '../../strings'
import { queryApi } from '../../api'
import type { UsageRow } from './facts'
import { formatCpu, formatMemory } from './quantity'
import { usageGraphModel, usageGraphQueryOptions, type UsageGraphTarget } from './usageGraph'

const P = 'dashboards.alertEnrich'

const fmt = (resource: 'cpu' | 'memory', v: number | null, none: string) => (v === null ? none : resource === 'cpu' ? formatCpu(v) : formatMemory(v))

// The press of the person is the only thing that reads: one range read while the graph is shown, kept for the
// two minutes of the card's reads, and none when it is folded again.
export function UsageGraphButton({ row, target }: { row: UsageRow; target: UsageGraphTarget }) {
  const { t } = useTranslation()
  const [shown, setShown] = useState(false)
  return (
    <>
      <ActionButton size="xsmall" className="h-8 shrink-0" aria-expanded={shown} onClick={() => setShown((v) => !v)} data-testid="enrich-usage-graph-button">
        {t(`${P}.${shown ? 'usageGraphHide' : 'usageGraph'}`)}
      </ActionButton>
      {shown && <UsageGraphChart row={row} target={target} />}
    </>
  )
}

function UsageGraphChart({ row, target }: { row: UsageRow; target: UsageGraphTarget }) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const cluster = target.cluster || currentCluster || ''
  const [windowAt] = useState(() => Date.now())
  const q = useQuery(usageGraphQueryOptions(cluster, row, target, windowAt, queryApi.range))
  if (q.isError) return <p className="basis-full text-xs text-fg-critical-contrast" data-testid="enrich-usage-graph-failed">{t(`${P}.usageGraphFailed`, { reason: failureText(q.error) })}</p>
  if (q.data === undefined) return <p className="basis-full text-xs text-fg-neutral-subtle" data-testid="enrich-usage-graph-loading">{t('common.loading', { defaultValue: 'Loading…' })}</p>
  if (!q.data.available) return <p className="basis-full text-xs text-fg-neutral-subtle" data-testid="enrich-usage-graph-no-store">{t(`${P}.usageGraphNoStore`)}</p>
  const model = usageGraphModel(q.data, row.resource, row.request, row.limit, target.startsAt)
  if (!model) return <p className="basis-full text-xs text-fg-neutral-subtle" data-testid="enrich-usage-graph-none">{t(`${P}.usageGraphNone`)}</p>
  const none = t(`${P}.notSet`)
  const text = t(`${P}.usageGraphLabel`, { resource: t(`${P}.${row.resource}`), peak: fmt(row.resource, model.peak, '-'), last: fmt(row.resource, model.last, '-'), request: fmt(row.resource, row.request, none), limit: fmt(row.resource, row.limit, none) })
  const { started } = model
  const startText = started && t(`${P}.${'x' in started ? 'usageGraphStart' : started.off === 'before' ? 'usageGraphStartBefore' : 'usageGraphStartAfter'}`, { time: formatTime(target.startsAt) })
  const label = startText ? `${text}. ${startText}` : text
  // the label sits outside the stretched box; past the middle it ends at its line, so it is not cut off
  const at = started && 'x' in started ? started.x : null
  return (
    <div className="basis-full">
      {startText && (
        <p className="relative h-4 text-xs text-fg-neutral-muted" data-testid="enrich-usage-graph-start-label">
          <span className="absolute whitespace-nowrap" style={at === null ? { left: 0 } : { left: `${at}%`, transform: at > 50 ? 'translateX(-100%)' : undefined }}>{startText}</span>
        </p>
      )}
      <Box padding="none" className="bg-bg-layer-default">
      <svg role="img" aria-label={label} viewBox="0 0 100 100" preserveAspectRatio="none" className="block h-16 w-full" data-testid="enrich-usage-graph">
        <title>{label}</title>
        {at !== null && <line x1={at} x2={at} y1="0" y2="100" strokeWidth="1" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" className="stroke-fg-neutral-muted" data-testid="enrich-usage-graph-start" />}
        <polyline points={model.points} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="stroke-stroke-informative-solid" data-testid="enrich-usage-graph-line" />
        {model.requestY !== null && <line x1="0" x2="100" y1={model.requestY} y2={model.requestY} strokeWidth="1" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" className="stroke-fg-neutral-muted" data-testid="enrich-usage-graph-request" />}
        {model.limitY !== null && <line x1="0" x2="100" y1={model.limitY} y2={model.limitY} strokeWidth="2" vectorEffect="non-scaling-stroke" className="stroke-fg-neutral" data-testid="enrich-usage-graph-limit" />}
      </svg>
      </Box>
    </div>
  )
}
