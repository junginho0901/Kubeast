import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { retryFilters } from './readIssuesState'

// The head's Try again reads again the failed reads of the panels on this screen, not what the cache keeps of others.

describe('the head\'s Try again', () => {
  it('reads again a failed read a panel here holds, and no other failed read the cache keeps', async () => {
    const qc = new QueryClient()
    const calls: string[] = []
    const failing = (name: string) => () => { calls.push(name); return Promise.reject(new Error(name)) }
    const watch = (key: unknown[], name: string, enabled = true) => {
      const o = new QueryObserver(qc, { queryKey: key, queryFn: failing(name), retry: false, staleTime: Infinity, enabled })
      return o.subscribe(() => {})
    }
    const stops = [
      watch(['dashboards', 'query', 'c1', 'up', false, 1, 2, 15], 'here'),
      watch(['dashboards', 'query', 'c2', 'up', false, 1, 2, 15], 'other-cluster'),
    ]
    // a read left by another range: once failed, no panel holds it now
    await qc.prefetchQuery({ queryKey: ['dashboards', 'query', 'c1', 'up', false, 0, 1, 15], queryFn: failing('old-range'), retry: false })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.sort()).toEqual(['here', 'old-range', 'other-cluster'])
    calls.length = 0
    await qc.refetchQueries(retryFilters('c1'))
    expect(calls).toEqual(['here'])
    stops.forEach((s) => s())
  })
})
