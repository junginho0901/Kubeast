import { useLayoutEffect, type RefObject } from 'react'

const CHOSEN = ":scope > :is([aria-selected='true'], [aria-checked='true'], [aria-pressed='true'], [aria-current='page'])"

function place(box: HTMLElement | null) {
  const mark = box?.querySelector?.<HTMLElement>(':scope > [data-indicator-mark]')
  if (!box || !mark) return
  const chosen = box.querySelector<HTMLElement>(CHOSEN)
  if (!chosen || chosen.offsetWidth === 0) {
    delete box.dataset.indicator
    return
  }
  mark.style.width = `${chosen.offsetWidth}px`
  mark.style.height = `${chosen.offsetHeight}px`
  mark.style.transform = `translate(${chosen.offsetLeft}px, ${chosen.offsetTop}px)`
  // the first placement does not travel: the transition starts with the second
  box.dataset.indicator = box.dataset.indicator ? 'moving' : 'placed'
}

/** Keeps the group's mark under its chosen item, so that it travels when the choice changes. */
export function useSlidingIndicator(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    place(box)
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => place(box))
    const watch = () => {
      sizes?.observe(box)
      for (const child of Array.from(box.children ?? [])) sizes?.observe(child)
    }
    watch()
    const changes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { watch(); place(box) })
    changes?.observe(box, { subtree: true, childList: true, characterData: true, attributeFilter: ['aria-selected', 'aria-checked', 'aria-pressed', 'aria-current'] })
    return () => {
      sizes?.disconnect()
      changes?.disconnect()
    }
  }, [ref])
}
