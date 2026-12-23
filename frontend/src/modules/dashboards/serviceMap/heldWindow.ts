import { useCallback, useMemo, useState } from 'react'

import { rangeWindow, type ServiceMapRange } from './serviceMap'

/** The window of a range ending at `at`, and whether `now` would end it in another minute (then a press of "Read again" takes the new one). */
export function renewedWindow(range: ServiceMapRange, held: { start: string; end: string }, now: number): { window: { start: string; end: string }; changed: boolean } {
  const window = rangeWindow(range, now)
  return { window, changed: window.start !== held.start || window.end !== held.end }
}

/**
 * The window a map screen reads, held from the moment it opened (or the range was chosen) until a press of "Read again": the read's
 * key does not change by itself as minutes pass, so a render the pointer causes starts no read and no "Reading" flash.
 */
export function useHeldWindow(range: ServiceMapRange): { window: { start: string; end: string }; renew: () => boolean } {
  const [held, setHeld] = useState(() => ({ range, at: Date.now() }))
  // another range is another read: its window starts now, not at the time the screen opened
  if (held.range !== range) setHeld({ range, at: Date.now() })
  const at = held.at
  const window = useMemo(() => rangeWindow(range, at), [range, at])
  // true: the window moved on, so the key changed and the read follows; false: the same minute, the caller asks again
  const renew = useCallback(() => {
    const now = Date.now()
    if (!renewedWindow(range, window, now).changed) return false
    setHeld({ range, at: now })
    return true
  }, [range, window])
  return { window, renew }
}
