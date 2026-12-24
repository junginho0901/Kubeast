import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import '../strings'
import { dragWindow, windowShare } from './rangeDrag'
import { formatTime } from '../zoneTime'

/**
 * A bar standing for the first range: drag over it to pick a window of that range as the second range of a comparison.
 * The two time boxes stay the way to type a range (and the only one without a pointer); this only fills them.
 */
export default function RangeStrip({ fromMs, toMs, picked, onPick }: {
  fromMs: number
  toMs: number
  picked: { fromMs: number; toMs: number } | null
  onPick: (win: { fromMs: number; toMs: number }) => void
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null)
  const local = (clientX: number) => clientX - (ref.current?.getBoundingClientRect().left ?? 0)
  const width = () => ref.current?.getBoundingClientRect().width ?? 0
  const live = drag ? dragWindow(fromMs, toMs, drag.x0, drag.x1, width()) : null
  const shown = windowShare(fromMs, toMs, live ?? picked ?? { fromMs: 0, toMs: 0 })
  const stamp = (ms: number) => formatTime(ms)
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="profiles-strip">
      <div
        ref={ref}
        role="img"
        aria-label={t('dashboards.profiles.stripLabel', { from: stamp(fromMs), to: stamp(toMs) })}
        className="relative h-6 w-full max-w-xl cursor-col-resize touch-none select-none rounded border border-slate-600 bg-slate-800/40"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); setDrag({ x0: local(e.clientX), x1: local(e.clientX) }) }}
        onPointerMove={(e) => { if (drag) setDrag({ x0: drag.x0, x1: local(e.clientX) }) }}
        onPointerUp={(e) => {
          const win = drag ? dragWindow(fromMs, toMs, drag.x0, local(e.clientX), width()) : null
          setDrag(null)
          if (win) onPick(win)
        }}
        onPointerCancel={() => setDrag(null)}
        data-testid="profiles-strip-bar"
      >
        {shown && <div className="absolute inset-y-0 rounded bg-primary-500/40 ring-1 ring-primary-500" style={{ left: `${shown.left * 100}%`, width: `${shown.width * 100}%` }} data-testid="profiles-strip-picked" />}
      </div>
      <span className="text-slate-400">{t('dashboards.profiles.stripHint')}</span>
    </div>
  )
}
