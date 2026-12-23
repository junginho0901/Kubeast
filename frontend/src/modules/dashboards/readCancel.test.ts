import { describe, expect, it } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'

import { panelReadOf, type Kept, type ReadSnapshot } from './usePanelResult'
import { panelState } from './panelState'
import { isPanelReadKey, isRefreshKey } from './queries'

// 5-2: a cancelled read puts each query back as it was before: an answer it had stays drawn, one it had not leaves the
// panel saying so, and the person can read it again.

const snap = (over: Partial<ReadSnapshot> = {}): ReadSnapshot => ({ skipped: false, pending: false, failed: false, dataUpdatedAt: 5, errorUpdatedAt: 0, ...over })
const answer = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }

describe('a panel whose reads were cancelled', () => {
  it('says it was cancelled when no read of it had an answer, and is not reading', () => {
    const { read } = panelReadOf(null, [snap({ pending: true, stopped: true })])
    expect(read).toMatchObject({ cancelled: true, loading: false, refreshing: false, result: null })
    expect(panelState(read)).toBe('cancelled')
  })

  it('is still reading while another of its reads is on its way', () => {
    const { read } = panelReadOf(null, [snap({ pending: true, stopped: true }), snap({ pending: true })])
    expect(read.cancelled).toBeUndefined()
    expect(read.loading).toBe(true)
  })

  it('keeps the answer it kept before and does not say it is cancelled', () => {
    const kept: Kept = { result: { ...answer, frames: [{ refId: 'A', name: 'a', labels: {}, times: [1], values: [1] }] }, readAt: 3 }
    const { read } = panelReadOf(kept, [snap({ pending: true, stopped: true })])
    expect(read.result).toBe(kept.result)
    expect(panelState(read)).toBe('shown')
  })

  it('is not stopped when the cancel left the answer the read had', () => {
    const { read } = panelReadOf(null, [snap({ data: { ...answer }, stopped: false })])
    expect(read.cancelled).toBeUndefined()
    expect(read.result).not.toBeNull()
  })
})

describe('cancelling a query of the cache', () => {
  const stateAfterCancel = async (first: boolean) => {
    const client = new QueryClient()
    let signal: AbortSignal | undefined
    const key = ['dashboards', 'query', 'c', '', 'up', false, 1, 2, 15]
    if (first) client.setQueryData(key, { value: 'before' })
    const observer = new QueryObserver(client, {
      queryKey: key,
      staleTime: Infinity,
      queryFn: ({ signal: s }) => new Promise((_resolve, reject) => { signal = s; s.addEventListener('abort', () => reject(new Error('aborted'))) }),
    })
    const stop = observer.subscribe(() => {})
    if (first) void observer.refetch()
    await Promise.resolve()
    await client.cancelQueries({ queryKey: key })
    const q = observer.getCurrentResult()
    stop()
    return { aborted: signal?.aborted, isPending: q.isPending, fetchStatus: q.fetchStatus, data: q.data, isError: q.isError }
  }

  it('aborts the request, and leaves a query with no answer pending and idle (stopped), not failed', async () => {
    expect(await stateAfterCancel(false)).toEqual({ aborted: true, isPending: true, fetchStatus: 'idle', data: undefined, isError: false })
  })

  it('keeps the answer a query had before a refresh that is cancelled', async () => {
    expect(await stateAfterCancel(true)).toMatchObject({ aborted: true, isPending: false, fetchStatus: 'idle', data: { value: 'before' }, isError: false })
  })

  it('stops only the reads of the stores, not a variable or the dashboard', () => {
    expect(isPanelReadKey(['dashboards', 'query', 'c'])).toBe(true)
    expect(isPanelReadKey(['dashboards', 'logs', 'c'])).toBe(true)
    expect(isPanelReadKey(['dashboards', 'variable', 'c'])).toBe(false)
    expect(isPanelReadKey(['dashboards', 'one', 'id'])).toBe(false)
    expect(isPanelReadKey(['pods', 'query'])).toBe(false)
  })

  it('is read again by Refresh for every kind a cancel stops, so a panel left cancelled reads on a refresh', () => {
    for (const kind of ['query', 'logs', 'logMetric', 'traceSearch', 'traceMetric', 'trace']) expect(isRefreshKey(['dashboards', kind, 'c'])).toBe(true)
    expect(isRefreshKey(['dashboards', 'variable', 'c'])).toBe(true)
    expect(isRefreshKey(['dashboards', 'variables', 'c'])).toBe(true)
    expect(isRefreshKey(['dashboards', 'one', 'id'])).toBe(false)
  })
})
