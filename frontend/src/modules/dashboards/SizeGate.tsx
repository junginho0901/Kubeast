import { useState, type ReactNode } from 'react'
import { ActionButton } from '@/components/ui/ActionButton'
import { useTranslation } from 'react-i18next'

import { GATE_LIMITS, gateKey, gateOf, type GateCounts, type GateLimits } from './bigPicture'

/**
 * Holds a picture back while it has more boxes or lines than the gate's limits, with how many and a button to draw it
 * anyway; a picture within the limits is drawn at once. The choice is the person's for this picture only: another
 * count that is over its limit asks again, unless the caller gives a viewKey, which then is what the choice is for
 * (a panel that refreshes keeps it while its series come and go).
 */
export default function SizeGate({ counts, limits = GATE_LIMITS, noun = 'graph', viewKey, children }: { counts: GateCounts; limits?: GateLimits; noun?: 'graph' | 'series'; viewKey?: string; children: ReactNode }) {
  const { t } = useTranslation()
  const gate = gateOf(counts, limits)
  const [shownFor, setShownFor] = useState('')
  const sizeKey = gateKey(counts, viewKey)
  if (!gate.blocked || shownFor === sizeKey) return <>{children}</>
  return (
    <div className="flex h-full min-h-0 flex-col items-start justify-center gap-2" data-testid="size-gate" data-over={gate.over}>
      <p className="text-xs text-fg-neutral-muted">{t(noun === 'series' ? 'dashboards.gate.bigSeries' : 'dashboards.gate.big', { nodes: counts.nodes, edges: counts.edges, limitNodes: limits.nodes, limitEdges: limits.edges })}</p>
      <ActionButton size="xsmall" onClick={() => setShownFor(sizeKey)} data-testid="size-gate-show">{t('dashboards.gate.show')}</ActionButton>
    </div>
  )
}
