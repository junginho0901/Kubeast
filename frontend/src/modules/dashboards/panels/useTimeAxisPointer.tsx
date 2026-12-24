import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'

import { useDragRange, type DragBind } from './useDragRange'
import { useSharedCursor } from './useSharedCursor'

// What a panel drawn along the dashboard's time axis (state timeline, status history, candlesticks) does with the pointer:
// a drag zooms the range (`useDragRange`) and the cursor over it is the one the graphs share (`useSharedCursor`). The panel
// puts `handlers` on the element holding its rows and marks the box that stands for the whole range with `data-track`.

export const TRACK = '[data-track]'

type Box = { left: number; width: number; top: number; height: number }

/** The box of the time axis inside `el` (the first element marked `data-track`; its width is the range) with the height of `el`. */
export function trackArea(el: HTMLElement): Box | null {
  const track = el.querySelector(TRACK)
  if (!track) return null
  const t = track.getBoundingClientRect()
  const h = el.getBoundingClientRect()
  return t.width > 0 ? { left: t.left, width: t.width, top: h.top, height: h.height } : null
}

export function useTimeAxisPointer({ syncKey, fromMs, toMs, onZoom }: { syncKey?: string; fromMs: number; toMs: number; onZoom?: (fromMs: number, toMs: number) => void }): {
  handlers: Partial<DragBind> & { onPointerLeave?: (e: ReactPointerEvent<HTMLElement>) => void }
  selection: CSSProperties | null
  frac: number | null
} {
  const cursor = useSharedCursor(syncKey, fromMs, toMs)
  const drag = useDragRange({ fromMs, toMs, onZoom, area: trackArea })
  const handlers: Partial<DragBind> & { onPointerLeave?: (e: ReactPointerEvent<HTMLElement>) => void } = {
    ...drag.bind,
    ...(syncKey ? {
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        drag.bind?.onPointerMove(e)
        // a button held that this panel did not press (a graph's drag carried over it) sends the graphs nothing: one dragging a selection reads the sender's own selection
        if (e.buttons !== 0 && !drag.pressing()) return
        const a = trackArea(e.currentTarget)
        if (!a) return
        const f = (e.clientX - a.left) / a.width
        cursor.publish(f >= 0 && f <= 1 ? f : null)
      },
      // leaving with a button held that this panel did not press (a graph's drag) tells the graphs nothing, as a move does
      onPointerLeave: (e: ReactPointerEvent<HTMLElement>) => {
        if (e.buttons !== 0 && !drag.pressing()) return
        cursor.publish(null)
      },
    } : {}),
  }
  return { handlers, selection: drag.selection, frac: cursor.frac }
}
