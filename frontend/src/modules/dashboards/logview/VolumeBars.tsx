import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatTime } from '../zoneTime'
import { tokenColor } from '../format'
import { barAt, barHeights, narrowTo, type Volume } from './volume'

// The volume bars over a logs panel: the lines this read brought, by span of the range, coloured by level. A drag across
// bars asks the view to narrow its range to that span (the view's one read); nothing is read here.
export default function VolumeBars({ volume, readLines, onNarrow }: { volume: Volume; readLines?: number; onNarrow?: (fromMs: number, toMs: number) => void }) {
  const { t } = useTranslation()
  const host = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)
  const at = (clientX: number): number => {
    const box = host.current?.getBoundingClientRect()
    return box && box.width > 0 ? barAt(volume, (clientX - box.left) / box.width) : 0
  }
  const end = () => {
    if (drag && onNarrow) {
      const range = narrowTo(volume, drag.from, drag.to)
      if (range) onNarrow(range.fromMs, range.toMs)
    }
    setDrag(null)
  }
  const lo = drag ? Math.min(drag.from, drag.to) : -1
  const hi = drag ? Math.max(drag.from, drag.to) : -1
  return (
    <div className="shrink-0" data-testid="logs-volume">
      <div
        ref={host}
        role="img"
        aria-label={t('dashboards.logView.volumeLabel', { count: volume.bars.reduce((n, b) => n + b.total, 0), from: formatTime(new Date(volume.fromMs).toISOString()), to: formatTime(new Date(volume.toMs).toISOString()) })}
        className={`flex h-10 items-end gap-px${onNarrow ? ' cursor-col-resize' : ''}`}
        onPointerDown={onNarrow ? (e) => setDrag({ from: at(e.clientX), to: at(e.clientX) }) : undefined}
        onPointerMove={onNarrow && drag ? (e) => setDrag({ from: drag.from, to: at(e.clientX) }) : undefined}
        onPointerUp={onNarrow ? end : undefined}
        onPointerLeave={onNarrow && drag ? () => setDrag(null) : undefined}
      >
        {volume.bars.map((b, i) => {
          const h = barHeights(b, volume.max)
          return (
            <div key={i} className={`flex h-full min-w-0 flex-1 flex-col justify-end${i >= lo && i <= hi ? ' bg-bg-neutral-weak-pressed/60' : ''}`} data-testid="logs-volume-bar" data-total={b.total} data-unread={b.unread}
              style={b.unread ? { backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 3px, color-mix(in srgb, var(--color-slate-400) 35%, transparent) 3px 4px)' } : undefined}
              title={b.unread ? t('dashboards.logView.barUnread', { time: formatTime(new Date(b.startMs).toISOString()) }) : t('dashboards.logView.barTitle', { time: formatTime(new Date(b.startMs).toISOString()), count: b.total, error: b.error, warn: b.warn })}>
              <div style={{ height: `${h.other}%`, backgroundColor: tokenColor('neutral') }} />
              <div style={{ height: `${h.warn}%`, backgroundColor: tokenColor('state-warn') }} />
              <div style={{ height: `${h.error}%`, backgroundColor: tokenColor('state-crit') }} />
            </div>
          )
        })}
      </div>
      {volume.bars.some((b) => b.unread) && readLines !== undefined && <p className="mt-0.5 text-t1 text-fg-neutral-muted" data-testid="logs-volume-basis">{t('dashboards.logView.volumeBasis', { count: readLines })}</p>}
      {onNarrow && <p className="mt-0.5 text-t1 text-fg-neutral-muted">{t('dashboards.logView.dragHint')}</p>}
    </div>
  )
}
