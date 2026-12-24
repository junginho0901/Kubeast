import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { visibleBarValues, type BarValue } from './trendLook'

// The values above a trend panel's bars (under a negative bar). The plot is a 100 by 100 box stretched over its cell, which
// would stretch any text in it, so these are HTML laid over the same cell, each placed by percentages and held to its bar's
// width so neighbouring values never run into each other; a bar narrower than the time series' own limit gets none. The layer
// is hidden from assistive technology: bare numbers without their series read as noise, and the time series' canvas has none.
export default function BarValueLabels({ items }: { items: BarValue[] }) {
  const host = useRef<HTMLDivElement>(null)
  const [px, setPx] = useState<number | null>(null)
  // measured before the first paint, so a narrow bar's value is never drawn for a frame; later widths come from the observer
  useLayoutEffect(() => {
    const w = host.current?.getBoundingClientRect?.().width
    if (typeof w === 'number' && w > 0) setPx(w)
  }, [])
  useEffect(() => {
    const el = host.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => setPx(entry.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={host} className="absolute inset-0" aria-hidden data-testid="trend-bar-values">
      {visibleBarValues(items, px).map((it) => (
        <span
          key={it.key}
          className={`absolute -translate-x-1/2 truncate text-center font-mono text-xs text-fg-neutral ${it.below ? 'mt-0.5' : '-translate-y-full'}`}
          style={{ left: `${it.centre}%`, top: `${it.top}%`, maxWidth: `${it.width}%` }}
          data-testid="trend-bar-value"
          data-below={it.below ? 'true' : undefined}
        >
          {it.text}
        </span>
      ))}
    </div>
  )
}
