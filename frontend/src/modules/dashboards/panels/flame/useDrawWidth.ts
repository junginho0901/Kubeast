import { useEffect, useState } from 'react'

// The box a flame graph is drawn in, measured, so one unit of the drawing is one pixel and its words keep their size in a
// narrow panel. The given width stands until the box is measured.
export function useDrawWidth(fallback: number): [(el: Element | null) => void, number] {
  const [el, setEl] = useState<Element | null>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(([entry]) => {
      const next = Math.floor(entry.contentRect.width)
      if (next > 0) setWidth(next)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, width]
}
