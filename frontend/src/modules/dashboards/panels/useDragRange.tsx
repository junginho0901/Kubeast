import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react'

import { pickedRange, type MsRange } from '../zoom'

// Drag across a drawn time axis (a state timeline, a status history, candlesticks) to zoom the dashboard's range to the span.
// The time zoom of the graphs (`zoom.ts`) is only read here: the span goes through its `pickedRange`, so a drag too short for
// a range is no zoom, and the hook keeps its own state apart from uPlot's.

/** How far (pixels) the pointer must move before a press is a drag and not a click. */
export const DRAG_PX = 4

/** The range the pointer moved over inside `area`, given by the two horizontal positions on the page; null for a click or a span too short. */
export function dragRange(area: { left: number; width: number }, x0: number, x1: number, fromMs: number, toMs: number): MsRange | null {
  if (!(area.width > 0) || Math.abs(x1 - x0) < DRAG_PX) return null
  const at = (x: number) => fromMs + Math.min(1, Math.max(0, (x - area.left) / area.width)) * (toMs - fromMs)
  return pickedRange(at(x0) / 1000, at(x1) / 1000)
}

export interface DragBind {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void
  onClickCapture: (e: ReactMouseEvent<HTMLElement>) => void
}

/** The hook: `area` gives the box of the time axis (the track of a row, the plot) as the press lands in it; null starts no drag. Without `onZoom` nothing is bound. */
export function useDragRange({ fromMs, toMs, onZoom, area }: { fromMs: number; toMs: number; onZoom?: (fromMs: number, toMs: number) => void; area: (el: HTMLElement) => { left: number; width: number; top: number; height: number } | null }): { bind: DragBind | undefined; selection: CSSProperties | null; pressing: () => boolean } {
  const [sel, setSel] = useState<CSSProperties | null>(null)
  const drag = useRef<{ x0: number; box: { left: number; width: number; top: number; height: number }; moved: boolean } | null>(null)
  const swallow = useRef(false)
  const pressing = () => drag.current !== null
  if (!onZoom) return { bind: undefined, selection: null, pressing }
  const style = (d: NonNullable<typeof drag.current>, x: number): CSSProperties => {
    const a = Math.min(Math.max(d.x0, d.box.left), d.box.left + d.box.width)
    const b = Math.min(Math.max(x, d.box.left), d.box.left + d.box.width)
    return { position: 'fixed', left: Math.min(a, b), width: Math.abs(b - a), top: d.box.top, height: d.box.height, pointerEvents: 'none' }
  }
  const bind: DragBind = {
    onPointerDown: (e) => {
      swallow.current = false
      if (e.button !== 0) return
      const box = area(e.currentTarget)
      if (!box || e.clientX < box.left || e.clientX > box.left + box.width) return
      drag.current = { x0: e.clientX, box, moved: false }
    },
    onPointerMove: (e) => {
      const d = drag.current
      if (!d) return
      if (!d.moved && Math.abs(e.clientX - d.x0) < DRAG_PX) return
      if (!d.moved) {
        d.moved = true
        e.currentTarget.setPointerCapture?.(e.pointerId)
      }
      setSel(style(d, e.clientX))
    },
    onPointerUp: (e) => {
      const d = drag.current
      drag.current = null
      setSel(null)
      if (!d?.moved) return
      swallow.current = true
      const r = dragRange(d.box, d.x0, e.clientX, fromMs, toMs)
      if (r) onZoom(r.fromMs, r.toMs)
    },
    onPointerCancel: () => {
      drag.current = null
      setSel(null)
    },
    // the click that ends a drag opens no menu
    onClickCapture: (e) => {
      if (!swallow.current) return
      swallow.current = false
      e.stopPropagation()
      e.preventDefault()
    },
  }
  return { bind, selection: sel, pressing }
}
