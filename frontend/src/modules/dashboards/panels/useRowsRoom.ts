import { useEffect, useRef, useState } from 'react'

/** The height and width a list of rows has, kept as the panel is resized; undefined until it is known (and where nothing measures). */
export function useRowsRoom<T extends HTMLElement>(): { ref: React.RefObject<T | null>; height: number | undefined; width: number | undefined } {
  const ref = useRef<T>(null)
  const [height, setHeight] = useState<number | undefined>(undefined)
  const [width, setWidth] = useState<number | undefined>(undefined)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      setHeight(Math.floor(entry.contentRect.height))
      setWidth(Math.floor(entry.contentRect.width))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { ref, height, width }
}
