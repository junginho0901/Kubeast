import { useLayoutEffect, type RefObject } from 'react'
import { OPEN_LIST } from './openList'

/**
 * Marks a window's body data-overflow once its content is taller than the room it has, which makes it the scroll box.
 * Not before: a scroll box clips the dropdown lists of a short form, and an open list is not counted as content.
 */
export function useBodyOverflow(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (!active || !el || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return
    const check = () => {
      if (el.querySelector(OPEN_LIST)) return
      el.toggleAttribute('data-overflow', el.scrollHeight > el.clientHeight + 1)
    }
    const sizes = new ResizeObserver(check)
    const watch = () => {
      sizes.observe(el)
      for (const child of el.children) sizes.observe(child)
      check()
    }
    const drawn = new MutationObserver(watch)
    drawn.observe(el, { childList: true, subtree: true })
    watch()
    return () => {
      sizes.disconnect()
      drawn.disconnect()
    }
  }, [ref, active])
}
