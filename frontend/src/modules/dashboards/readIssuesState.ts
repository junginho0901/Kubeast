import { createContext, useContext, useEffect, useState } from 'react'

// The reason several panels failed with is said once, at the dashboard's head; each of those panels says only that it
// is the same and keeps its own buttons. The panels read it from this context, which changes only when the reason
// does, so a panel's read changing draws that panel and the bar, not the others.
export const CommonReason = createContext<string | null>(null)

const READ_KINDS = ['query', 'logs', 'logMetric', 'traceSearch', 'traceMetric', 'trace']

/**
 * What the head's Try again reads again: the failed reads of this screen's panels only — a query a panel on the page
 * holds (type active: a read left from another range, another dashboard or a panel off the screen has none) of the
 * screen's cluster, not every failed read the cache still keeps.
 */
export function retryFilters(cluster: string) {
  return {
    queryKey: ['dashboards'],
    type: 'active' as const,
    predicate: (q: { state: { status: string }; queryKey: readonly unknown[] }) =>
      q.state.status === 'error' && READ_KINDS.includes(String(q.queryKey[1])) && q.queryKey[2] === cluster,
  }
}

/** The reason the dashboard's head says for several panels, or null. */
export const useCommonReason = (): string | null => useContext(CommonReason)

/** The seconds left until `at` (ms since 1970), counted down on a clock of its own while there are any. */
export function useCountdown(at: number | null): number {
  const left = () => (at === null ? 0 : Math.max(0, Math.ceil((at - Date.now()) / 1000)))
  const [secs, setSecs] = useState(left)
  useEffect(() => {
    setSecs(left())
    if (at === null || at <= Date.now()) return
    const timer = window.setInterval(() => {
      const next = left()
      setSecs(next)
      if (next === 0) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- left reads at
  }, [at])
  return secs
}
