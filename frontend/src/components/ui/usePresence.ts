import { useEffect, useState } from 'react'

/** How long each floating part takes to leave (SEED duration d2, side panel d6), in ms. */
export const EXIT_MS = { dialog: 100, menu: 100, snackbar: 100, bubble: 200, panel: 300 } as const

// no motion where it is not wanted or cannot be seen: reduced motion, unit tests, no window at all
export function skipMotion(): boolean {
  if (import.meta.env.MODE === 'test') return true
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Keeps a part drawn for `ms` after `open` turns false, so it can animate away; `closing` is true meanwhile. */
export function usePresence(open: boolean, ms: number): { present: boolean; closing: boolean } {
  const [was, setWas] = useState(open)
  const [leaving, setLeaving] = useState(false)
  if (was !== open) {
    setWas(open)
    setLeaving(!open && !skipMotion())
  }
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => setLeaving(false), ms)
    return () => window.clearTimeout(timer)
  }, [leaving, ms])
  return { present: open || leaving, closing: !open && leaving }
}
