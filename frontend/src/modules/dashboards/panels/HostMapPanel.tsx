import { useTranslation } from 'react-i18next'

import { displayValue, tokenColor } from '../format'
import { GAP, layoutMap } from '@/utils/cellGrid'
import { fieldFor, type PanelProps } from './common'
import { FRAME_WORDS } from './flame/frameWords'
import { hostCells, mapEntries } from './hostmap'
import { SelfNote } from './selfRead'

const MAP_W = 600

// A host map panel: a square a series (a node, a pod, any series the queries read), its colour the value's threshold step
// and a mark in it (! for a warning, x for a critical one) so that the colour is not the only sign, laid out as the
// console's node map lays out its cells. It asks for nothing of its own; at most HOST_MAX cells are drawn.
export default function HostMapPanel({ panel, result }: PanelProps) {
  const { t } = useTranslation()
  const { cells, left } = hostCells(panel, result.frames)
  if (cells.length === 0) return <SelfNote tone="quiet" text={panel.fieldDefaults?.noValue || t('dashboards.hostmap.none')} testId="hostmap-none" />
  const layout = layoutMap(MAP_W, mapEntries(cells))
  const text = (i: number) => displayValue(cells[i].value, fieldFor(panel, result.frames[cells[i].index], cells[i].index), panel.fieldDefaults?.noValue).text
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="hostmap-panel" data-cells={cells.length}>
      <div className="min-h-0 flex-1 overflow-auto">
        <svg role="img" aria-label={t('dashboards.hostmap.summary', { count: cells.length })} viewBox={`0 0 ${MAP_W} ${layout.height}`} preserveAspectRatio="xMinYMin meet" className="w-full" data-testid="hostmap-svg">
          {cells.map((c, i) => {
            const x = (i % layout.cols) * (layout.cell + GAP)
            const y = Math.floor(i / layout.cols) * (layout.cell + GAP)
            return (
              <g key={`${c.name}-${i}`} transform={`translate(${x},${y})`} data-testid="hostmap-cell" data-state={c.state} data-token={c.token}>
                <rect width={layout.cell} height={layout.cell} rx={4} fill={tokenColor(c.token)} fillOpacity={c.value === null ? 0.25 : 0.85} />
                {(c.state === 'warn' || c.state === 'crit') && <text x={layout.cell / 2} y={layout.cell / 2 + 4} fontSize={12} textAnchor="middle" {...FRAME_WORDS}>{c.state === 'crit' ? '×' : '!'}</text>}
                <title>{`${c.name}: ${text(i)}`}</title>
              </g>
            )
          })}
        </svg>
      </div>
      <ul className="sr-only" data-testid="hostmap-rows">
        {cells.map((c, i) => <li key={`${c.name}-${i}`}>{t('dashboards.hostmap.row', { name: c.name, value: text(i), state: t(`dashboards.hostmap.state.${c.state}`) })}</li>)}
      </ul>
      {left > 0 && <p className="text-xs text-fg-neutral-muted" data-testid="hostmap-more">{t('dashboards.hostmap.more', { count: left })}</p>}
    </div>
  )
}
