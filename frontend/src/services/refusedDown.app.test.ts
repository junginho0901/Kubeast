import { QueryObserver, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { keepSameRead } from '@/utils/keepSameRead'
import { appQueryClient } from './refusedDown'

// The rules of refusedDown as the app's own client (main.tsx) makes them: the same function builds it here.

const err = (status: number) => Object.assign(new Error(`s${status}`), { response: { status, data: { detail: `s${status}` } } })
const answering = (qc: QueryClient, key: QueryKey, what: () => unknown) =>
  qc.fetchQuery({ queryKey: key, queryFn: async () => { const w = what(); if (typeof w === 'number') throw err(w); return w }, staleTime: 0, retry: false }).catch(() => undefined)

describe('the app query client', () => {
  it('keeps what /auth/me holds when it is refused, whichever observer of the key asks', async () => {
    const qc = appQueryClient()
    // observers of one key with options of their own, as the screens have them
    const a = new QueryObserver(qc, { queryKey: ['me'], queryFn: async () => ({ id: 1 }), retry: false, staleTime: 30_000 })
    const b = new QueryObserver(qc, { queryKey: ['me'], queryFn: async () => ({ id: 1 }), staleTime: 30000 })
    const stops = [a.subscribe(() => {}), b.subscribe(() => {})]
    await a.refetch()
    await answering(qc, ['me'], () => 403)
    expect(qc.getQueryData(['me'])).toEqual({ id: 1 })
    expect(a.getCurrentResult()).toMatchObject({ status: 'error', data: { id: 1 } })
    expect(b.getCurrentResult()).toMatchObject({ status: 'error', data: { id: 1 } })
    await answering(qc, ['me'], () => 401)
    expect(qc.getQueryData(['me'])).toEqual({ id: 1 })
    stops.forEach((s) => s())
  })

  it('takes down a read other than /auth/me that is refused', async () => {
    const qc = appQueryClient()
    await answering(qc, ['other'], () => [1])
    await answering(qc, ['other'], () => 403)
    expect(qc.getQueryData(['other'])).toBeUndefined()
  })

  // a list read in pages: a refused page takes down the rows of its read, and while it is read again no page stands in for it
  const pageKey = (page: number): QueryKey => ['rows', { q: 'a', offset: (page - 1) * 50, limit: 50 }]
  const pageOptions = (key: QueryKey, qf: () => Promise<string[]>) => ({ queryKey: key, queryFn: qf, retry: false, staleTime: 0, placeholderData: keepSameRead(key, ['offset', 'limit']) })

  it('draws no page of a refused read while the refused page is read again, nor the cached rows of the page it moves to', async () => {
    const qc = appQueryClient()
    const releases: Array<(rows: string[]) => void> = []
    let mode: 'rows' | 'refuse' | 'hold' = 'rows'
    const read = (page: number) => async () => {
      if (mode === 'refuse') throw err(403)
      if (mode === 'hold') return new Promise<string[]>((resolve) => { releases.push(resolve) })
      return [`p${page}`]
    }
    const obs = new QueryObserver<string[]>(qc, pageOptions(pageKey(1), read(1)))
    const stop = obs.subscribe(() => {})
    await obs.refetch()
    expect(obs.getCurrentResult().data).toEqual(['p1'])
    // page 2 is refused while page 1's rows are the placeholder
    mode = 'refuse'
    obs.setOptions(pageOptions(pageKey(2), read(2)))
    await obs.refetch().catch(() => undefined)
    expect(obs.getCurrentResult()).toMatchObject({ status: 'error', data: undefined })
    // the rows of page 1 went with the refusal of its read
    expect(qc.getQueryData(pageKey(1))).toBeUndefined()
    // the refused page is read again: no page of the read is drawn while it is on its way
    mode = 'hold'
    void obs.refetch().catch(() => undefined)
    expect(obs.getCurrentResult()).toMatchObject({ isFetching: true, data: undefined, isPlaceholderData: false })
    // and the screen moves back to page 1 meanwhile: its cached rows are gone too
    obs.setOptions(pageOptions(pageKey(1), read(1)))
    expect(obs.getCurrentResult().data).toBeUndefined()
    for (const r of releases) r(['late'])
    stop()
  })

  it('leaves the other pages of the refused read as a read that was refused: an error with no answer, not a success with none', async () => {
    const qc = appQueryClient()
    await qc.fetchQuery(pageOptions(pageKey(1), async () => ['p1']))
    await qc.fetchQuery(pageOptions(pageKey(2), async () => { throw err(403) })).catch(() => undefined)
    expect(qc.getQueryState(pageKey(1))).toMatchObject({ status: 'error', data: undefined })
    expect(qc.getQueryState(pageKey(1))?.error).toBeTruthy()
  })

  it('draws a placeholder again once the read has answered', async () => {
    const qc = appQueryClient()
    const obs = new QueryObserver<string[]>(qc, pageOptions(pageKey(1), async () => ['p1']))
    const stop = obs.subscribe(() => {})
    await obs.refetch()
    let mode: 'rows' | 'refuse' = 'refuse'
    obs.setOptions(pageOptions(pageKey(2), async () => { if (mode === 'refuse') throw err(403); return ['p2'] }))
    await obs.refetch()
    mode = 'rows'
    await obs.refetch()
    expect(obs.getCurrentResult().data).toEqual(['p2'])
    let release: (rows: string[]) => void = () => {}
    obs.setOptions(pageOptions(pageKey(3), () => new Promise<string[]>((resolve) => { release = resolve })))
    expect(obs.getCurrentResult()).toMatchObject({ data: ['p2'], isPlaceholderData: true })
    release(['p3'])
    stop()
  })

  it('is the client main.tsx makes, and the only one it makes', () => {
    const main = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8')
    expect(main).toContain('appQueryClient()')
    expect(main).not.toContain('new QueryClient(')
  })
})
