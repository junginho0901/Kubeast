import { useEffect, type RefObject } from 'react'

type Box = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight' | 'scrollLeft' | 'scrollWidth' | 'clientWidth'>

/** Whether more content lies before or after what a scroll box shows. */
export function scrollEdges(el: Box, axis: 'x' | 'y') {
  const at = axis === 'y' ? el.scrollTop : el.scrollLeft
  const size = axis === 'y' ? el.scrollHeight : el.scrollWidth
  const view = axis === 'y' ? el.clientHeight : el.clientWidth
  return { before: at > 1, after: size - view - at > 1 }
}

/** Marks the box with data-fog-before / data-fog-after as it scrolls, grows or is redrawn. */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, axis: 'x' | 'y' = 'y', active = true): void {
  useEffect(() => {
    const el = ref.current
    if (!active || !el || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return
    const mark = () => {
      const { before, after } = scrollEdges(el, axis)
      el.toggleAttribute('data-fog-before', before)
      el.toggleAttribute('data-fog-after', after)
    }
    const sizes = new ResizeObserver(mark)
    const watch = () => {
      sizes.observe(el)
      for (const child of el.children) sizes.observe(child)
      mark()
    }
    const drawn = new MutationObserver(watch)
    drawn.observe(el, { childList: true, subtree: true })
    el.addEventListener('scroll', mark, { passive: true })
    watch()
    return () => {
      sizes.disconnect()
      drawn.disconnect()
      el.removeEventListener('scroll', mark)
    }
  }, [ref, axis, active])
}
