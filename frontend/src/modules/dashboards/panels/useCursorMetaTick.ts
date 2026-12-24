import { useEffect, useState } from 'react'

import { onCursorMeta } from './seriesDraw'

/**
 * A number that changes when the graph a shared cursor comes from moves to another series, so a graph on a Filtered
 * tooltip draws again with that series' rows. `skip` leaves the graph whose own pointer is the sender out (it draws itself).
 */
export function useCursorMetaTick(syncKey: string | undefined, filtered: boolean, skip?: () => boolean): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!syncKey || !filtered) return
    return onCursorMeta(syncKey, () => { if (!skip?.()) setTick((n) => n + 1) })
    // skip reads a ref, so it is the same for the life of the graph
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey, filtered])
  return tick
}
