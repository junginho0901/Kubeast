import { useEffect, useRef, useState } from 'react'

import type { IntervalState } from '@/services/api/alertInbox'

// The store's clock now, from the time it answered and how long ago that answer came, so the viewer's clock being off
// changes nothing. It moves every 30 seconds, as often as the alert list is read, and when the tab is shown again.
export function useStoreNow(evaluatedAt?: string, receivedAt?: number): number | undefined {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const id = setInterval(tick, 30_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  if (!evaluatedAt) return undefined
  return Date.parse(evaluatedAt) + (receivedAt ? Math.max(0, now - receivedAt) : 0)
}

// The change to read the answer again for, while the tab is shown: the latest one now past of those the server
// foresaw after it worked the states out, later than the one already read for. One read sees every change before it,
// so an answer that gives a past one again, or a read that fails, asks nothing more.
export function rereadDue(intervals: IntervalState[], names: string[], evaluatedAt: string | undefined, storeNow: number | undefined, visible: boolean, readFor: number): number | undefined {
  if (!visible || !evaluatedAt || storeNow === undefined) return undefined
  const from = Math.max(Date.parse(evaluatedAt), readFor)
  const past = intervals
    .filter((s) => names.includes(s.name) && s.next_change)
    .map((s) => Date.parse(s.next_change!))
    .filter((at) => at > from && at <= storeNow)
  return past.length ? Math.max(...past) : undefined
}

export function useRereadOnce(intervals: IntervalState[] | undefined, names: string[], evaluatedAt: string | undefined, storeNow: number | undefined, reread: () => void) {
  const readFor = useRef(0)
  useEffect(() => {
    const due = rereadDue(intervals ?? [], names, evaluatedAt, storeNow, document.visibilityState === 'visible', readFor.current)
    if (due === undefined) return
    readFor.current = due
    reread()
  })
}
