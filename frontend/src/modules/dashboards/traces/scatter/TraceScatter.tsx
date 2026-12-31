import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatTime } from '../../zoneTime'
import { formattedText } from '../../format'
import { formatValue } from '@/utils/valueFormat'
import type { TraceRow } from '../traceSearch'
import { scatterOf } from './scatterModel'

const W = 360
const H = 110
const PAD = 8

// A search's traces as points over the time they started and the time they took; a failed trace is a cross, the others
// a circle, a picked one is ringed. A point under the pointer shows its trace in a line below (never in a layer over
// the chart); pressing a point picks it for the comparison. The keyboard's way to the same is the table's checkboxes,
// so the points are not tab stops. Drawn from the rows the search read; it reads nothing.
export default function TraceScatter({ rows, picks, onPick }: { rows: TraceRow[]; picks: string[]; onPick: (traceId: string) => void }) {
  const { t } = useTranslation()
  const scatter = useMemo(() => scatterOf(rows), [rows])
  const [hover, setHover] = useState<string | null>(null)
  if (scatter.total === 0) return null
  const hovered = scatter.points.find((p) => p.traceId === hover)
  const px = (x: number) => PAD + x * (W - 2 * PAD)
  const py = (y: number) => H - PAD - y * (H - 2 * PAD)
  return (
    <div className="px-1 pt-1" data-testid="trace-scatter">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full" role="img" aria-label={t('dashboards.traces.scatter.label', { shown: scatter.shown, total: scatter.total })}>
        <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} className="stroke-stroke-neutral-solid" strokeWidth={1} />
        <line x1={PAD} y1={PAD} x2={PAD} y2={H - PAD} className="stroke-stroke-neutral-solid" strokeWidth={1} />
        {scatter.points.map((p) => {
          const picked = picks.includes(p.traceId)
          const cx = px(p.x)
          const cy = py(p.y)
          return (
            <g
              key={p.traceId}
              data-testid="trace-scatter-point"
              data-error={p.error ? 'true' : undefined}
              data-picked={picked ? 'true' : undefined}
              className="cursor-pointer"
              onMouseEnter={() => setHover(p.traceId)}
              onMouseLeave={() => setHover((h) => (h === p.traceId ? null : h))}
              onClick={() => onPick(p.traceId)}
            >
              <title>{`${p.traceId.slice(0, 16)}: ${formattedText(formatValue(p.durationMs, 'ms'))}`}</title>
              {p.error
                ? <path d={`M${cx - 3},${cy - 3}L${cx + 3},${cy + 3}M${cx - 3},${cy + 3}L${cx + 3},${cy - 3}`} className="stroke-fg-critical" strokeWidth={1.5} fill="none" />
                : <circle cx={cx} cy={cy} r={2.5} className="fill-fg-brand" />}
              {picked && <circle cx={cx} cy={cy} r={6} className="stroke-fg-neutral" strokeWidth={1.5} fill="none" />}
              <circle cx={cx} cy={cy} r={7} fill="transparent" />
            </g>
          )
        })}
      </svg>
      <p className="text-xs text-fg-neutral-muted" data-testid="trace-scatter-count">
        {t('dashboards.traces.scatter.count', { shown: scatter.shown, total: scatter.total })}
        {scatter.shown < scatter.total ? ` ${t('dashboards.traces.scatter.thinned')}` : ''}
      </p>
      <p className="min-h-4 text-xs text-fg-neutral" aria-live="off" data-testid="trace-scatter-hover">
        {hovered ? t('dashboards.traces.scatter.hover', { id: hovered.traceId.slice(0, 16), start: formatTime(hovered.startMs), duration: formattedText(formatValue(hovered.durationMs, 'ms')), error: hovered.error ? t('dashboards.traces.scatter.failed') : '' }) : ''}
      </p>
    </div>
  )
}
