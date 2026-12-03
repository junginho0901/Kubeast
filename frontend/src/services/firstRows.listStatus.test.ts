import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { followList } from './useKubeWatchList'
import { watchMultiplexer } from './watchMultiplexer'
import { setCurrentClusterRef } from './clusterRef'
import { firstRowsOn, rowsFirst } from './firstRows'
import { getListStatus, recordListStatus, resetListStatus } from './listStatusStore'

// A list whose own read failed says so under the table (services/listStatusStore, "Could not load …"); a read of the
// list that answers clears it. First rows that come over the socket answer the list without a read, so they clear it too:
// an empty list under that note would read as a failed read, not as a list with nothing in it.

// The tests run in node: a window that carries events, before the store adds its listeners to it as it loads, so the
// event first rows send reaches the store as in a browser.
vi.hoisted(() => {
  ;(globalThis as { window?: unknown }).window ??= new EventTarget()
})

const listKey = ['workloads', 'deployments', 'demo']
const path = '/apis/apps/v1/namespaces/demo/deployments'
const readUrl = '/cluster/namespaces/demo/deployments'
const row = (name: string) => ({ name, namespace: 'demo', status: 'Available' })
const names = (rows: unknown) => (rows as { name: string }[] | undefined)?.map((one) => one.name)
const frame = (type: string, extra: object = {}) => ({ type, clusterId: 'self', path, query: 'watch=1', ...extra })
const resyncRows = (n: number) => frame('RESYNC', { n, data: { rows: true } })
const rowsOf = (n: number, rows: unknown) => frame('ROWS', { n, data: rows })
const rowsEnd = (n: number, count: number) => frame('ROWS_END', { n, data: { count } })
const rowsNone = (reason: string, n?: number) => frame('ROWS_NONE', { ...(n === undefined ? {} : { n }), data: { reason } })
const on = { prometheus: { enabled: true }, sharedWatch: { firstRows: true } }

// What the API client's interceptor does for a list read that failed on the server: the list's status, then the error.
const failedRead = (reason: string, code?: string) => async () => {
  recordListStatus({ url: readUrl, state: 'error', code: 503, reason })
  throw Object.assign(new Error(`Request failed with status code 503`), { code, config: { url: readUrl } })
}

describe('first rows and the status of a list whose own read failed', () => {
  let listener: ((message: unknown) => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    setCurrentClusterRef('self')
    resetListStatus()
    listener = undefined
    vi.spyOn(watchMultiplexer, 'subscribe').mockImplementation(async (_msg, l) => {
      listener = l as (message: unknown) => void
      return () => {}
    })
    vi.spyOn(watchMultiplexer, 'unsubscribe').mockImplementation(() => {})
    vi.spyOn(watchMultiplexer, 'answers').mockImplementation(() => false)
    vi.spyOn(watchMultiplexer, 'follows').mockImplementation(() => false)
    vi.spyOn(watchMultiplexer, 'onSocketClosed').mockImplementation(() => () => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetListStatus()
    setCurrentClusterRef('')
  })

  function open(get: () => Promise<unknown>, options: { switchOn?: boolean } = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (options.switchOn !== false) client.setQueryData(['cluster-features', 'self'], on)
    const read = vi.fn(get)
    const observer = new QueryObserver(client, { queryKey: listKey, queryFn: rowsFirst(read) })
    const stopObserver = observer.subscribe(() => {})
    const stopList = followList(client, { clusterId: 'self', paths: [path], query: 'watch=1', queryKey: listKey, firstRows: firstRowsOn(client) })
    return {
      client,
      read,
      rows: () => client.getQueryData(listKey),
      send: (message: unknown) => listener!(message),
      stop: () => {
        stopList()
        stopObserver()
      },
    }
  }

  it('an empty first rows list clears the failure of the read before it', async () => {
    const list = open(failedRead('the store did not answer'))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsNone('nohub'))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.read).toHaveBeenCalledTimes(1)
    expect(getListStatus('deployments')).toEqual({ state: 'error', code: 503, reason: 'the store did not answer' })

    list.send(resyncRows(1))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsOf(1, []))
    list.send(rowsEnd(1, 0))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.rows()).toEqual([])
    expect(getListStatus('deployments')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.read).toHaveBeenCalledTimes(1)
    list.stop()
  })

  it('first rows with rows clear it too, and a later failed read says so again', async () => {
    let fail = true
    const list = open(async () => {
      if (fail) return failedRead('first')()
      return [row('web')]
    })
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsNone('nohub'))
    await vi.advanceTimersByTimeAsync(0)
    expect(getListStatus('deployments')?.state).toBe('error')

    list.send(resyncRows(1))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsOf(1, [row('api'), row('web')]))
    list.send(rowsEnd(1, 2))
    await vi.advanceTimersByTimeAsync(0)
    expect(names(list.rows())).toEqual(['api', 'web'])
    expect(getListStatus('deployments')).toBeUndefined()

    // the next turn sends no rows and its read fails: the note comes back, as for any failed read
    list.send(resyncRows(2))
    list.send(rowsNone('failed', 2))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(list.read).toHaveBeenCalledTimes(2)
    expect(getListStatus('deployments')).toEqual({ state: 'error', code: 503, reason: 'first' })
    fail = false
    list.stop()
  })

  it('first rows clear only the failure of their own list', async () => {
    recordListStatus({ url: '/cluster/namespaces/demo/pods', state: 'error', code: 500, reason: 'pods failed' })
    const list = open(failedRead('the store did not answer'))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsNone('nohub'))
    await vi.advanceTimersByTimeAsync(0)

    list.send(resyncRows(1))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsOf(1, [row('web')]))
    list.send(rowsEnd(1, 1))
    await vi.advanceTimersByTimeAsync(0)
    expect(getListStatus('deployments')).toBeUndefined()
    expect(getListStatus('pods')).toEqual({ state: 'error', code: 500, reason: 'pods failed' })
    list.stop()
  })

  it('rows that do not come leave the failure as it was', async () => {
    const list = open(failedRead('the store did not answer'))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsNone('nohub'))
    await vi.advanceTimersByTimeAsync(0)
    list.send(resyncRows(1))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsOf(1, [row('web')]))
    list.send(rowsEnd(1, 2)) // a count that differs: the list reads itself, and that read fails again
    await vi.advanceTimersByTimeAsync(10_000)
    expect(list.read).toHaveBeenCalledTimes(2)
    expect(getListStatus('deployments')?.state).toBe('error')
    list.stop()
  })

  // A read of the list that answers clears its status whatever the read before it did, and rows that come answer it so.
  it('after a read cancelled as the cluster changed, rows that come clear the status as a read that answers does', async () => {
    recordListStatus({ url: readUrl, state: 'error', code: 503, reason: 'an earlier read' })
    const list = open(async () => {
      throw Object.assign(new Error('canceled'), { code: 'ERR_CANCELED', config: { url: readUrl } })
    })
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsNone('nohub'))
    await vi.advanceTimersByTimeAsync(0)
    list.send(resyncRows(1))
    await vi.advanceTimersByTimeAsync(0)
    list.send(rowsOf(1, []))
    list.send(rowsEnd(1, 0))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.rows()).toEqual([])
    expect(getListStatus('deployments')).toBeUndefined()
    list.stop()
  })

  it('with the switch off a failed read is the list status alone, as before', async () => {
    const list = open(failedRead('the store did not answer'), { switchOn: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(list.read).toHaveBeenCalledTimes(1)
    expect(getListStatus('deployments')?.state).toBe('error')
    list.stop()
  })
})
