import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// TanStack Query runs refetchInterval only where it sees a window (isServer, read when it loads): one before any import
vi.hoisted(() => {
  if (typeof window === 'undefined') {
    Object.assign(globalThis, { window: Object.assign(new EventTarget(), { location: { search: '', pathname: '/' } }) })
  }
})

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider, QueryObserver, type QueryFunction } from '@tanstack/react-query'
import { queryDefaults, readTimedOnReturn, RETURN_SPREAD_MS } from '@/services/queryDefaults'
import { usePrometheusQuery } from '@/hooks/usePrometheusQuery'
import { useDashboardQueries } from './hooks/useDashboardQueries'

// The Dashboard's reads on a timer — the overview every 15 s, the problem pods every 30 s, the node list every minute —
// and the Prometheus sections' every 30 s went on asking a read the cluster refused, each with its retry, for as long as
// the page stayed open: a grant limited to namespaces sent the refused node list twice a minute.

const read = vi.hoisted(() => ({ options: [] as any[], cluster: 'c1' }))
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const real = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...real,
    useQuery: (options: any, client?: never) => {
      read.options.push(options)
      return real.useQuery(options, client)
    },
  }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: read.cluster }) }))

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: {} } })
const refusedRead = () => vi.fn(async () => { throw httpError(403) })
const answeredRead = () => vi.fn(async () => ({ answered: true }))

// the options a hook reads a key with, on cluster `cluster`
function optionsOf(head: string, cluster: string, useHook: () => void) {
  read.options.length = 0
  read.cluster = cluster
  const Probe = () => { useHook(); return null }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)))
  const options = read.options.find((o) => o.queryKey[0] === head)
  expect(options?.queryKey[1]).toBe(cluster)
  return options
}
const useDashboard = () => useDashboardQueries({
  selectedResourceType: null, selectedPodStatus: null, isIssuesModalOpen: false, issuesWindowMinutes: null,
  includeRestartHistory: false, isStorageModalOpen: false, isOptimizationModalOpen: false, optimizationNamespace: '',
  storageActiveTab: 'pvcs', podQuery: { q: '', page: 1 },
})
const usePrometheus = () => { usePrometheusQuery(['cluster-cpu'], 'up') }

const READS = [
  { head: 'cluster-overview', hook: useDashboard, every: 15_000 },
  { head: 'dashboard-problem-pods', hook: useDashboard, every: 30_000 },
  { head: 'nodes', hook: useDashboard, every: 60_000 },
  { head: 'prometheus', hook: usePrometheus, every: 30_000 },
]
const WINDOW = 3 * 60_000 + 1_000

describe('a read on a timer the cluster refused', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // with the app's defaults, as main.tsx gives every query; a Prometheus read asks once the features have come
  const onScreen = (client: QueryClient, options: any, queryFn: QueryFunction<unknown>) =>
    new QueryObserver(client, { ...options, queryFn, enabled: true })
  const clientOf = () => new QueryClient({ defaultOptions: { queries: queryDefaults } })

  for (const { head, hook, every } of READS) {
    it(`${head}: refused, is read once while the screen stays open; one that answers is read every ${every / 1000} s`, async () => {
      const options = optionsOf(head, 'c1', hook)
      const refused = refusedRead()
      const answered = answeredRead()
      const stops = [onScreen(clientOf(), options, refused).subscribe(() => {}), onScreen(clientOf(), options, answered).subscribe(() => {})]
      await vi.advanceTimersByTimeAsync(WINDOW)
      expect({ refused: refused.mock.calls.length, answered: answered.mock.calls.length })
        .toEqual({ refused: 1, answered: 1 + Math.floor(WINDOW / every) })
      stops.forEach((stop) => stop())
    })
  }

  it('cluster-overview: asked again on another cluster, and on that one every 15 s while it answers', async () => {
    const client = clientOf()
    const refused = refusedRead()
    const observer = onScreen(client, optionsOf('cluster-overview', 'c1', useDashboard), refused)
    const stop = observer.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refused).toHaveBeenCalledTimes(1)

    // the page under the other cluster: the same useQuery with that cluster's key
    const answered = answeredRead()
    observer.setOptions({ ...optionsOf('cluster-overview', 'c2', useDashboard), queryFn: answered, enabled: true })
    await vi.advanceTimersByTimeAsync(31_000)
    expect({ refused: refused.mock.calls.length, answered: answered.mock.calls.length }).toEqual({ refused: 1, answered: 3 })
    stop()
  })

  // the cluster's RBAC edited with kubectl while the page stays open: /auth/me answers as before
  it('nodes: allowed later, read again on the same screen when the person comes back to the tab, then every minute', async () => {
    const client = clientOf()
    client.mount()
    let allowed = false
    const read = vi.fn(async () => {
      if (!allowed) throw httpError(403)
      return []
    })
    const stop = onScreen(client, optionsOf('nodes', 'c1', useDashboard), read).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(WINDOW)
    expect(read).toHaveBeenCalledTimes(1)

    allowed = true
    window.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(61_000)
    expect(read).toHaveBeenCalledTimes(3)
    stop()
    client.unmount()
  })

  // the Dashboard's own read of the node list (function timer everyUntilRefused, staleTime 30 s) when the tab is shown
  // again 45 s after its answer: read once more at the return's turn; one the cluster refused is not
  it('nodes: an answered read is read once on the return of the tab, a refused one is not', async () => {
    const rnd = vi.spyOn(Math, 'random').mockReturnValue(0)
    const client = clientOf()
    const listeners = new Set<(focused: boolean) => void>()
    const refusedClient = clientOf()
    const focus = { subscribe: (l: (focused: boolean) => void) => { listeners.add(l); return () => { listeners.delete(l) } } }
    const undo = [readTimedOnReturn(client, focus), readTimedOnReturn(refusedClient, focus)]
    const options = optionsOf('nodes', 'c1', useDashboard)
    const answered = answeredRead()
    const refused = refusedRead()
    const stops = [onScreen(client, options, answered).subscribe(() => {}), onScreen(refusedClient, options, refused).subscribe(() => {})]
    await vi.advanceTimersByTimeAsync(45_000)
    listeners.forEach((l) => l(true))
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS)
    expect({ answered: answered.mock.calls.length, refused: refused.mock.calls.length }).toEqual({ answered: 2, refused: 1 })
    stops.forEach((stop) => stop())
    undo.forEach((u) => u())
    rnd.mockRestore()
  })
})
