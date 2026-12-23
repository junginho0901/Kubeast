import { useEffect, useRef, type ReactNode } from 'react'

import { fitReport, type FitSample } from './autoHeight'

// What a panel shows while it has nothing of its own to size by: the answer is not in, the drawing is let go far from the
// screen, a screen inside it loads, or a log tail follows (its lines come one by one).
const HOLD = '[data-testid="panel-waiting"], [data-testid="panel-far"], [data-fit-wait], [data-testid="logs-tail"]'

/**
 * The height the panel's frame takes when nothing gives it one: the frame and its box are let go of the grid's height, read
 * and put back in one go, so no frame is painted in between. A scrolled list keeps its place.
 */
function naturalHeight(box: HTMLElement, frame: HTMLElement): number {
  const scrolled = [...frame.querySelectorAll<HTMLElement>('[data-list-bounded], .overflow-auto')].map((n) => [n, n.scrollTop] as const).filter(([, top]) => top > 0)
  const before = [box.style.height, frame.style.height]
  box.style.height = 'auto'
  frame.style.height = 'auto'
  const height = frame.getBoundingClientRect().height
  box.style.height = before[0]
  frame.style.height = before[1]
  for (const [n, top] of scrolled) n.scrollTop = top
  return height
}

/**
 * Draws a panel as it is and tells how many grid rows its content takes (autoHeight.ts), measured from the panel's own
 * drawing. A change of the content or of the size measures again, at most once a frame. Nothing is read from a store.
 */
export default function FitHeight({ id, active, onRows, children }: { id: string; active: boolean; onRows: (id: string, rows: number | undefined) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (!active || !el) {
      onRows(id, undefined)
      return
    }
    let frame = 0
    let trail: FitSample[] = []
    const measure = () => {
      frame = 0
      const panel = el.firstElementChild as HTMLElement | null
      if (!panel) return
      // a waiting panel is not even let go: nothing of it is read
      const waiting = !!panel.querySelector(HOLD)
      const width = el.getBoundingClientRect().width
      const at = Date.now()
      const rows = fitReport(trail, { height: waiting ? 0 : naturalHeight(el, panel), width, waiting }, at)
      // the measure writes heights of its own, which are no change of the panel
      mutate.takeRecords()
      if (rows === undefined) return
      if (rows !== trail[trail.length - 1]?.rows) trail = [...trail.slice(-1), { rows, width, at }]
      onRows(id, rows)
    }
    const soon = () => {
      if (!frame) frame = window.requestAnimationFrame(measure)
    }
    const mutate = new MutationObserver(soon)
    soon()
    const resize = new ResizeObserver(soon)
    resize.observe(el)
    // a dragged column width changes a style and no element
    mutate.observe(el, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style'] })
    // an image that loads and a details box that opens change the height with no change of the elements
    el.addEventListener('load', soon, true)
    el.addEventListener('toggle', soon, true)
    return () => {
      resize.disconnect()
      mutate.disconnect()
      el.removeEventListener('load', soon, true)
      el.removeEventListener('toggle', soon, true)
      if (frame) window.cancelAnimationFrame(frame)
      onRows(id, undefined)
    }
  }, [id, active, onRows])
  return <div ref={box} className="h-full" data-fit-height={active ? '' : undefined}>{children}</div>
}
