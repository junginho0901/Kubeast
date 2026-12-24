import { useEffect, useState } from 'react'

/** How long a panel's width must hold still before the panel reads with it. */
export const WIDTH_SETTLE_MS = 250

/**
 * `value` once it has held for `ms`: the first value is given at once, and 0 (not measured) never waits. A width that
 * is dragged is drawn as it moves (the drawing measures itself) while the read waits for the width it stops at.
 */
export function useSettled(value: number, ms: number = WIDTH_SETTLE_MS): number {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    if (value === settled) return
    if (settled === 0 || value === 0) {
      setSettled(value)
      return
    }
    const timer = window.setTimeout(() => setSettled(value), ms)
    return () => window.clearTimeout(timer)
  }, [value, settled, ms])
  return settled === 0 || value === 0 ? value : settled
}
