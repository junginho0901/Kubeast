import { useEffect, useState, type RefObject } from 'react'

/** How far from the screen a panel's drawing is let go: two screens' height above and below it. */
export const FAR_MARGIN = '200% 0px'

/**
 * The element is more than two screens away: true then, false again when it comes back within them. Unknown (false)
 * until the first look, and where the browser has no IntersectionObserver.
 */
export function useFarScreen(ref: RefObject<Element | null>, margin = FAR_MARGIN): boolean {
  const [far, setFar] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1]
      if (last) setFar(!last.isIntersecting)
    }, { rootMargin: margin })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, margin])
  return far
}
