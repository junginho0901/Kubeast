import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { followList } from './useKubeWatchList'
import { watchMultiplexer } from './watchMultiplexer'
import { setCurrentClusterRef } from './clusterRef'
import { firstRowsOn, rowsFirst } from './firstRows'
import { FORBIDDEN_EVENT, LIST_STATUS_EVENT } from './api/client'
import { isListForbidden, resetForbidden } from './forbiddenStore'

// Review test (v0.8.4 H-8). A list read that answers sends LIST_STATUS_EVENT ok (services/api/client), and the forbidden
// store then forgets the kind's refusals of other namespaces (forgetRefusedElsewhere): a person refused the deployments of
// namespace a who picks namespace b, where they may list them, no longer sees "No permission". First rows answer the
// list of b without a read and send no such event, so the refusal of a stays over the rows of b.

// The tests run in node: a window that carries events before the stores add their listeners to it as they load.
vi.hoisted(() => {
  ;(globalThis as { window?: unknown }).window ??= new EventTarget()
})

const on = { prometheus: { enabled: true }, sharedWatch: { firstRows: true } }
const row = (name: string, namespace: string) => ({ name, namespace, status: 'Available' })
const pathOf = (ns: string) => `/apis/apps/v1/namespaces/${ns}/deployments`
const urlOf = (ns: string) => `/cluster/namespaces/${ns}/deployments`

const showNamespace = (ns: string) => {
  ;(window as unknown as { location: { search: string } }).location = { search: `?namespace=${ns}` }
}

// What the API client does for a read of the list: a 403 dispatches FORBIDDEN_EVENT and fails, an answer dispatches
// LIST_STATUS_EVENT ok and gives the rows.
const refusedRead = (ns: string) => async () => {
  window.dispatchEvent(new CustomEvent(FORBIDDEN_EVENT, { detail: { url: urlOf(ns), list: true, cluster: 'self' } }))
  throw Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 }, config: { url: urlOf(ns) } })
}
const answeredRead = (ns: string) => async () => {
  window.dispatchEvent(new CustomEvent(LIST_STATUS_EVENT, { detail: { url: urlOf(ns), state: 'ok', cluster: 'self' } }))
  return [row('web', ns)]
}

describe('review: first rows and a refusal of the same kind in the namespace the page left', () => {
  let listener: ((message: unknown) => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    setCurrentClusterRef('self')
    resetForbidden()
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
    resetForbidden()
    setCurrentClusterRef('')
  })

  function open(ns: string, get: () => Promise<unknown>, switchOn: boolean) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (switchOn) client.setQueryData(['cluster-features', 'self'], on)
    const key = ['workloads', 'deployments', ns]
    const read = vi.fn(get)
    const observer = new QueryObserver(client, { queryKey: key, queryFn: rowsFirst(read) })
    const stopObserver = observer.subscribe(() => {})
    const stopList = followList(client, { clusterId: 'self', paths: [pathOf(ns)], query: 'watch=1', queryKey: key, firstRows: firstRowsOn(client) })
    const frame = (type: string, extra: object = {}) => ({ type, clusterId: 'self', path: pathOf(ns), query: 'watch=1', ...extra })
    return {
      read,
      rows: () => client.getQueryData(key),
      send: (type: string, extra: object = {}) => listener!(frame(type, extra)),
      stop: () => {
        stopList()
        stopObserver()
      },
    }
  }

  it.each([
    ['switch off (v0.8.3: the read of b answers)', false],
    ['switch on (first rows answer b)', true],
  ])('%s: the refusal of namespace a goes once the list of b answers', async (_name, switchOn) => {
    showNamespace('a')
    const a = open('a', refusedRead('a'), switchOn)
    await vi.advanceTimersByTimeAsync(0)
    if (switchOn) a.send('ROWS_NONE', { data: { reason: 'nohub' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(a.read).toHaveBeenCalledTimes(1)
    expect(isListForbidden('deployments')).toBe(true)
    a.stop()

    showNamespace('b')
    const b = open('b', answeredRead('b'), switchOn)
    await vi.advanceTimersByTimeAsync(0)
    if (switchOn) {
      b.send('RESYNC', { n: 1, data: { rows: true } })
      b.send('ROWS', { n: 1, data: [row('web', 'b')] })
      b.send('ROWS_END', { n: 1, data: { count: 1 } })
      await vi.advanceTimersByTimeAsync(0)
      expect(b.read).not.toHaveBeenCalled()
    }
    expect(b.rows()).toEqual([row('web', 'b')])
    // the page shows the deployments of b: "No permission to view Deployments" is the refusal of a, which it left
    expect(isListForbidden('deployments')).toBe(false)
    b.stop()
  })
})
