import { InfiniteQueryObserver, QueryClient, QueryObserver, keepPreviousData } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { applyWatchMessage } from '@/services/useKubeWatchList'
import { refreshList } from '@/hooks/useRefresh'
import { refusedDownCache } from './refusedDown'

// A refusal (403) after an answer was held takes the answer down in the query cache, so the query is as one whose first
// read was refused; no later failure, placeholder or watch frame brings the answer back.

const err = (status: number) => Object.assign(new Error(`s${status}`), { response: { status, data: { detail: `s${status}` } } })
const client = () => new QueryClient({ queryCache: refusedDownCache(), defaultOptions: { queries: { retry: false, staleTime: 0 } } })
const answering = (qc: QueryClient, key: unknown[], what: () => unknown) =>
  qc.fetchQuery({ queryKey: key, queryFn: async () => { const w = what(); if (typeof w === 'number') throw err(w); return w }, staleTime: 0 }).catch(() => undefined)
const view = (qc: QueryClient, key: unknown[]) => {
  const r = new QueryObserver(qc, { queryKey: key, queryFn: async () => ({}) }).getCurrentResult()
  return { status: r.status, isError: r.isError, isLoading: r.isLoading, isFetching: r.isFetching, data: r.data, hasError: !!r.error }
}

describe('a refusal after an answer was held', () => {
  it('leaves the query as a first read that was refused', async () => {
    const qc = client()
    await answering(qc, ['held'], () => [1, 2, 3])
    await answering(qc, ['held'], () => 403)
    await answering(qc, ['first'], () => 403)
    expect(view(qc, ['held'])).toEqual(view(qc, ['first']))
    expect(view(qc, ['held'])).toMatchObject({ status: 'error', data: undefined, isLoading: false, isFetching: false, hasError: true })
  })

  it('is not brought back by a 502 after it', async () => {
    const qc = client()
    await answering(qc, ['k'], () => [1])
    await answering(qc, ['k'], () => 403)
    await answering(qc, ['k'], () => 502)
    expect(qc.getQueryData(['k'])).toBeUndefined()
    expect(view(qc, ['k'])).toMatchObject({ status: 'error', data: undefined })
  })

  it('comes back by a read that works', async () => {
    const qc = client()
    await answering(qc, ['k'], () => [1])
    await answering(qc, ['k'], () => 403)
    await answering(qc, ['k'], () => [4])
    expect(view(qc, ['k'])).toMatchObject({ status: 'success', data: [4], hasError: false })
  })

  it('leaves another failure as it was: the answer held with the failure', async () => {
    const qc = client()
    await answering(qc, ['k'], () => [1])
    await answering(qc, ['k'], () => 502)
    expect(view(qc, ['k'])).toMatchObject({ status: 'error', data: [1] })
  })

  it('leaves a part refused inside an answer (a 200) alone', async () => {
    const qc = client()
    await answering(qc, ['k'], () => ({ items: [1], metrics_refused: 'no' }))
    await answering(qc, ['k'], () => ({ items: [2], metrics_refused: 'no' }))
    expect(qc.getQueryData(['k'])).toEqual({ items: [2], metrics_refused: 'no' })
  })

  it('takes down a list read by an infinite query', async () => {
    const qc = client()
    const obs = new InfiniteQueryObserver(qc, { queryKey: ['inf'], queryFn: async () => { throw err(403) }, initialPageParam: 0, getNextPageParam: () => undefined })
    qc.setQueryData(['inf'], { pages: [[1], [2]], pageParams: [0, 1] })
    await obs.refetch()
    expect(obs.getCurrentResult()).toMatchObject({ status: 'error', data: undefined, isLoading: false })
  })

  it('is not kept by keepPreviousData when the page asked is the one refused', async () => {
    const qc = client()
    const opts = (page: number) => ({ queryKey: ['paged', page], queryFn: async () => { if (page === 2) throw err(403); return [page] }, placeholderData: keepPreviousData })
    const obs = new QueryObserver(qc, opts(1))
    await obs.refetch()
    obs.setOptions(opts(2))
    await obs.refetch()
    expect(obs.getCurrentResult()).toMatchObject({ status: 'error', data: undefined, isPlaceholderData: false })
    // and the page that was held and then refused is not the placeholder of the next one
    qc.setQueryData(['paged', 1], [1])
    await answering(qc, ['paged', 1], () => 403)
    obs.setOptions(opts(3))
    expect(obs.getCurrentResult().data).toBeUndefined()
  })

  it('is not written again by a frame of its watch', async () => {
    const qc = client()
    await answering(qc, ['live'], () => [{ metadata: { name: 'a', namespace: 'n' } }])
    await answering(qc, ['live'], () => 403)
    applyWatchMessage(qc, ['live'], { type: 'DATA', data: { type: 'ADDED', object: { metadata: { name: 'b', namespace: 'n' } } } })
    expect(qc.getQueryData(['live'])).toBeUndefined()
    expect(view(qc, ['live'])).toMatchObject({ status: 'error', data: undefined })
  })

  it('takes down a list a Refresh read and the refresh fails as a query error', async () => {
    const qc = client()
    await answering(qc, ['list'], () => [1])
    await expect(refreshList(qc, ['list'], async () => { throw err(403) })).rejects.toBeTruthy()
    expect(view(qc, ['list'])).toMatchObject({ status: 'error', data: undefined })
  })
})
