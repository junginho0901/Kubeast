import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { RESIZE_STEP } from './dockLayout'

interface Props {
  /** `height`: the line over the Dock. `width`: the line left of the Split. */
  axis: 'height' | 'width'
  label: string
  value: number
  min: number
  max: number
  /** the window on the other side of the line: where the focus goes should the line go */
  of: number
  /** the size a press brings back from the largest */
  rest: number
  /** the size under way: drawn at once, no render */
  onPreview: (size: number) => void
  /** the size let go of: the page makes room for it once */
  onCommit: (size: number) => void
}

// a pointer that went no further than this pressed the line
const SLIP = 3

/** A separator dragged, or moved by its arrow keys, to size the box beside it; pressed, it goes large and back. */
export default function ResizeHandle({ axis, label, value, min, max, of, rest, onPreview, onCommit }: Props) {
  const drag = useRef<{ x: number; y: number; start: number; moved?: boolean } | null>(null)
  // the size not yet committed, and the frame that will draw it
  const next = useRef<number | null>(null)
  const frame = useRef(0)
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current) }, [])
  const within = (size: number) => Math.min(Math.max(size, min), max)
  // how far the pointer went along the line's own direction of sizing, and whether it went anywhere
  const along = (d: { x: number; y: number }, e: PointerEvent) => (axis === 'height' ? d.y - e.clientY : d.x - e.clientX)
  const slipped = (d: { x: number; y: number }, e: PointerEvent) => Math.abs(d.x - e.clientX) <= SLIP && Math.abs(d.y - e.clientY) <= SLIP

  const preview = (el: HTMLElement) => {
    frame.current = 0
    if (next.current === null) return
    el.setAttribute('aria-valuenow', String(next.current))
    onPreview(next.current)
  }
  const commit = (el: HTMLElement) => {
    if (frame.current) cancelAnimationFrame(frame.current)
    const size = next.current
    if (size === null) return
    preview(el)
    next.current = null
    onCommit(size)
  }

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault() // no text is selected by the drag
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, start: value }
  }
  const moved = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    if (!d.moved && slipped(d, e)) return
    // a drag the other way (a scrollbar, a swipe) is no press, and sizes nothing
    d.moved = true
    if (next.current === null && Math.abs(along(d, e)) <= SLIP) return
    // both lines grow their box towards the top left
    next.current = within(d.start + along(d, e))
    const el = e.currentTarget
    // one drawing to a frame, however often the pointer moves
    if (!frame.current) frame.current = requestAnimationFrame(() => preview(el))
  }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    // sizing without a drag (WCAG 2.2 SC 2.5.7)
    if (!d.moved && e.type === 'pointerup') next.current = d.start < max ? max : within(rest)
    commit(e.currentTarget)
  }
  const press = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = next.current ?? value
    const [grow, shrink] = axis === 'height' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
    const to = e.key === grow ? from + RESIZE_STEP : e.key === shrink ? from - RESIZE_STEP : e.key === 'Home' ? min : e.key === 'End' ? max : null
    if (to === null) return
    e.preventDefault()
    next.current = within(to)
    preview(e.currentTarget)
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === 'height' ? 'horizontal' : 'vertical'}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      data-dock-handle={of}
      // 24px to take hold of, reaching over the page's side; the line drawn stays on the edge
      className={`z-10 touch-none select-none after:absolute hover:after:bg-fg-brand/60 focus-visible:after:bg-fg-brand/60 focus-visible:outline-none ${
        axis === 'height' ? 'absolute inset-x-0 -top-5 h-6 cursor-row-resize after:inset-x-0 after:bottom-0 after:h-2' : 'fixed bottom-0 top-[var(--app-bar-h,0px)] right-[var(--dock-split,0px)] -mr-1 w-6 cursor-col-resize after:inset-y-0 after:right-0 after:w-2'
      }`}
      onPointerDown={down}
      onPointerMove={moved}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
      onKeyDown={press}
      // a held key draws each step and commits once
      onKeyUp={(e) => commit(e.currentTarget)}
      onBlur={(e) => commit(e.currentTarget)}
    />
  )
}
