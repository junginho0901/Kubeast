// What the resource drawer tells the floating chat while its "Related panels" tab is open (useAIContext): the object, the
// cluster, the span read and each panel as the panel itself says it (PanelFrame's tell, from panelState) — never a value.

import type { AIContextInput } from '@/hooks/useAIContext'
import { WORDS } from '../dashboardLayer'
import type { PanelShown } from '../panelState'

export interface RelatedAbout {
  kind: string
  name: string
  namespace?: string
  cluster: string
  fromMs: number
  toMs: number
}

export function relatedLayer(about: RelatedAbout, panels: Record<string, PanelShown>): AIContextInput {
  const list = Object.entries(panels).map(([name, p]) => ({ name, ...p }))
  const counts = new Map<PanelShown['state'], number>()
  for (const p of list) counts.set(p.state, (counts.get(p.state) ?? 0) + 1)
  const said = [...counts].map(([state, n]) => `${n} ${WORDS[state]}`).join(', ')
  return {
    source: 'RelatedPanels',
    summary: `Related panels of ${about.kind} ${about.name}${about.namespace ? ` (${about.namespace})` : ''} on ${about.cluster} · the last hour · ${list.length} panels${said ? `: ${said}` : ''}`,
    data: {
      screen: 'resource_drawer_related_panels',
      kind: about.kind,
      name: about.name,
      ...(about.namespace ? { namespace: about.namespace } : {}),
      cluster: about.cluster,
      range: { from_ms: about.fromMs, to_ms: about.toMs },
      panel_states: Object.fromEntries(counts),
      panels: list.map((p) => ({ name: p.name, title: p.title, kind: p.kind, state: p.state, ...(p.reason ? { reason: p.reason } : {}), ...(p.series !== undefined ? { series: p.series } : {}), ...(p.more_series ? { more_series: p.more_series } : {}) })),
    },
  }
}
