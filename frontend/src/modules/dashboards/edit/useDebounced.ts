import { useEffect, useState } from 'react'

/** How long the variable editor's selector text stays the same before the label reads that follow it go out. */
export const EXPR_SETTLE_MS = 600

/** The value once it has stayed the same for `ms`: a read made from it goes out after the typing stops, not on each key. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    if (Object.is(settled, value)) return
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms, settled])
  return settled
}
