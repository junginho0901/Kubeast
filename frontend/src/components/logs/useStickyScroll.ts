import { useEffect, useRef, type RefObject } from 'react'
import { atEnd, pausesFollow, resumesFollow, type TailInput } from '@/utils/logLines/tail'

/**
 * A log box that follows its newest line only while it is at its end. Scrolling up (wheel, an arrow, Page Up, Home, a touch
 * drag, a press on the bar) calls `pause`; reaching the end again, by the wheel, a key or the bar, calls `resume`. While
 * not paused each change of `change` moves the box to its end, once, after the lines were drawn: a box the person has
 * moved is never pulled down.
 */
export function useStickyScroll(
  box: RefObject<HTMLElement | null>,
  change: unknown,
  control: { paused: boolean; pause: () => void; resume: () => void },
): void {
  const ctl = useRef(control)
  useEffect(() => {
    ctl.current = control
  })

  useEffect(() => {
    const el = box.current
    if (!el) return
    const input = (e: TailInput) => {
      if (pausesFollow(e)) ctl.current.pause()
      else if (resumesFollow(e) && atEnd(el)) ctl.current.resume()
    }
    const onWheel = (e: WheelEvent) => input({ kind: 'wheel', deltaY: e.deltaY })
    const onKey = (e: KeyboardEvent) => input({ kind: 'key', key: e.key })
    const onTouch = () => input({ kind: 'touch' })
    const onPointerDown = (e: PointerEvent) => {
      // a press on the bar: the box itself, to the right of its content
      if (e.target === el && e.offsetX >= el.clientWidth) input({ kind: 'bar' })
    }
    // the scroll event is no input: it only ends a pause once the box is at its very end again. A pause that came from a
    // small step up (inside the 24 px that count as the end for a wheel) is not ended by the scroll event it made.
    const onScroll = () => {
      if (ctl.current.paused && atEnd(el, 2)) ctl.current.resume()
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('keydown', onKey)
    el.addEventListener('touchmove', onTouch, { passive: true })
    el.addEventListener('pointerdown', onPointerDown)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('keydown', onKey)
      el.removeEventListener('touchmove', onTouch)
      el.removeEventListener('pointerdown', onPointerDown)
      el.removeEventListener('scroll', onScroll)
    }
  }, [box])

  useEffect(() => {
    const el = box.current
    if (el && !ctl.current.paused) el.scrollTop = el.scrollHeight
  }, [box, change])
}
