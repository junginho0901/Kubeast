import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { followList } from './useKubeWatchList'
import { watchMultiplexer } from './watchMultiplexer'
import { setCurrentClusterRef } from './clusterRef'
import { firstRowsOn, rowsFirst } from './firstRows'
import { FORBIDDEN_EVENT, LIST_STATUS_EVENT, type ListStatusDetail } from './api/client'
import { isListForbidden, resetForbidden } from './forbiddenStore'
import { getListStatus, resetListStatus } from './listStatusStore'

// A list read that answers sends LIST_STATUS_EVENT ok (services/api/client), and the stores take it: the list status
// store clears the kind's failure ("Could not load …"), and the forbidden store forgets the kind's refusals of other
// namespaces (forgetRefusedElsewhere), so a person refused the deployments of namespace a who picks namespace b, where
// they may list them, no longer sees "No permission". First rows answer the list of b without a read, and send the same
// event for it.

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

const refuse = (url: string) => window.dispatchEvent(new CustomEvent(FORBIDDEN_EVENT, { detail: { url, list: true, cluster: 'self' } }))

// What the API client does for a read of the list: a 403 dispatches FORBIDDEN_EVENT and fails, a 503 dispatches
// LIST_STATUS_EVENT error and fails, an answer dispatches LIST_STATUS_EVENT ok and gives the rows.
const refusedRead = (ns: string) => async () => {
  refuse(urlOf(ns))
  throw Object.assign(new Error('Request failed with status code 403'), { response: { status: 403 }, config: { url: urlOf(ns) } })
}
const failedRead = (ns: string) => async () => {
  const detail: ListStatusDetail = { url: urlOf(ns), state: 'error', code: 503, reason: 'the store did not answer', cluster: 'self' }
  window.dispatchEvent(new CustomEvent(LIST_STATUS_EVENT, { detail }))
  throw Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 }, config: { url: urlOf(ns) } })
}
const answeredRead = (ns: string) => async () => {
  window.dispatchEvent(new CustomEvent(LIST_STATUS_EVENT, { detail: { url: urlOf(ns), state: 'ok', cluster: 'self' } }))
  return [row('web', ns)]
}

describe('first rows and a refusal of the same kind in the namespace the page left', () => {
  let listener: ((message: unknown) => void) | undefined
  let told: ListStatusDetail[]
  const tell = (e: Event) => told.push((e as CustomEvent<ListStatusDetail>).detail)

  beforeEach(() => {
    vi.useFakeTimers()
    setCurrentClusterRef('self')
    resetForbidden()
    resetListStatus()
    listener = undefined
    told = []
    window.addEventListener(LIST_STATUS_EVENT, tell)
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
    window.removeEventListener(LIST_STATUS_EVENT, tell)
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetForbidden()
    resetListStatus()
    setCurrentClusterRef('')
  })

  // listPath: the page's own path when a grant limited to namespaces parts it into watchPath (useKubeWatchList)
  function open(ns: string, get: () => Promise<unknown>, switchOn: boolean, scope: { watchPath?: string; listPath?: string } = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (switchOn) client.setQueryData(['cluster-features', 'self'], on)
    const key = ['workloads', 'deployments', ns]
    const read = vi.fn(get)
    const watchPath = scope.watchPath ?? pathOf(ns)
    const observer = new QueryObserver(client, { queryKey: key, queryFn: rowsFirst(read) })
    const stopObserver = observer.subscribe(() => {})
    const stopList = followList(client, { clusterId: 'self', paths: [watchPath], query: 'watch=1', queryKey: key, firstRows: firstRowsOn(client), listPath: scope.listPath })
    const frame = (type: string, extra: object = {}) => ({ type, clusterId: 'self', path: watchPath, query: 'watch=1', ...extra })
    const send = (type: string, extra: object = {}) => listener!(frame(type, extra))
    return {
      read,
      rows: () => client.getQueryData(key),
      send,
      // a turn whose rows come: RESYNC{rows}, ROWS and ROWS_END
      answer: (n: number, rows: unknown[]) => {
        send('RESYNC', { n, data: { rows: true } })
        send('ROWS', { n, data: rows })
        send('ROWS_END', { n, data: { count: rows.length } })
      },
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

  it.each([
    ['switch off (v0.8.3: the read of b answers)', false],
    ['switch on (first rows answer b)', true],
  ])('%s: the failure of the read of namespace a goes once the list of b answers', async (_name, switchOn) => {
    showNamespace('a')
    const a = open('a', failedRead('a'), switchOn)
    await vi.advanceTimersByTimeAsync(0)
    if (switchOn) a.send('ROWS_NONE', { data: { reason: 'nohub' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(getListStatus('deployments')).toEqual({ state: 'error', code: 503, reason: 'the store did not answer' })
    a.stop()

    showNamespace('b')
    const b = open('b', answeredRead('b'), switchOn)
    await vi.advanceTimersByTimeAsync(0)
    if (switchOn) {
      b.answer(1, [row('web', 'b')])
      await vi.advanceTimersByTimeAsync(0)
      expect(b.read).not.toHaveBeenCalled()
    }
    expect(b.rows()).toEqual([row('web', 'b')])
    // "Could not load deployments (server error 503)" was the read of a: the empty row and the floating chat drop it
    expect(getListStatus('deployments')).toBeUndefined()
    b.stop()
  })

  it('first rows send the event a read of their list sends, once a turn, for that list alone', async () => {
    showNamespace('b')
    const b = open('b', answeredRead('b'), true)
    await vi.advanceTimersByTimeAsync(0)
    b.answer(1, [row('web', 'b')])
    await vi.advanceTimersByTimeAsync(0)
    expect(told).toEqual([{ url: urlOf('b'), state: 'ok', cluster: 'self' }])
    b.answer(2, [row('api', 'b'), row('web', 'b')])
    await vi.advanceTimersByTimeAsync(0)
    expect(told).toEqual([{ url: urlOf('b'), state: 'ok', cluster: 'self' }, { url: urlOf('b'), state: 'ok', cluster: 'self' }])
    expect(b.read).not.toHaveBeenCalled()
    b.stop()
  })

  it('a refusal of another kind stays when first rows answer this one', async () => {
    showNamespace('a')
    refuse(urlOf('a'))
    refuse('/cluster/namespaces/a/services')
    showNamespace('b')
    const b = open('b', answeredRead('b'), true)
    await vi.advanceTimersByTimeAsync(0)
    b.answer(1, [row('web', 'b')])
    await vi.advanceTimersByTimeAsync(0)
    expect(isListForbidden('deployments')).toBe(false)
    expect(isListForbidden('services')).toBe(true)
    b.stop()
  })

  it('the refusal of the address that answers goes, even with no rows in the answer', async () => {
    showNamespace('b')
    refuse(urlOf('b'))
    refuse(urlOf('a'))
    const b = open('b', answeredRead('b'), true)
    await vi.advanceTimersByTimeAsync(0)
    b.answer(1, [])
    await vi.advanceTimersByTimeAsync(0)
    // the first rows of b answer the list of b: its refusal goes with the one of a, which the page left
    expect(isListForbidden('deployments')).toBe(false)
    expect(told).toEqual([{ url: urlOf('b'), state: 'ok', cluster: 'self' }])
    b.stop()
  })

  it('a refusal of a description of the same kind in that namespace stays when its list answers', async () => {
    showNamespace('b')
    refuse(urlOf('b'))
    refuse(`${urlOf('b')}/web/describe`)
    const b = open('b', answeredRead('b'), true)
    await vi.advanceTimersByTimeAsync(0)
    b.answer(1, [row('web', 'b')])
    await vi.advanceTimersByTimeAsync(0)
    expect(isListForbidden('deployments')).toBe(true)
    b.stop()
  })

  it('a turn whose rows do not come sends nothing itself: the read after it sends its own', async () => {
    showNamespace('b')
    const b = open('b', answeredRead('b'), true)
    await vi.advanceTimersByTimeAsync(0)
    b.send('RESYNC', { n: 1, data: { rows: true } })
    b.send('ROWS', { n: 1, data: [row('web', 'b')] })
    b.send('ROWS_END', { n: 1, data: { count: 2 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(b.read).toHaveBeenCalledTimes(1)
    expect(told).toEqual([{ url: urlOf('b'), state: 'ok', cluster: 'self' }])
    b.stop()
  })

  it('the list of every namespace, watched in the one namespace a grant holds, answers as the read of every namespace', async () => {
    showNamespace('all')
    refuse(urlOf('y'))
    expect(isListForbidden('deployments')).toBe(true)
    const all = open('all', async () => [], true, { watchPath: pathOf('x'), listPath: '/apis/apps/v1/deployments' })
    await vi.advanceTimersByTimeAsync(0)
    all.answer(1, [row('web', 'x')])
    await vi.advanceTimersByTimeAsync(0)
    expect(all.read).not.toHaveBeenCalled()
    // the page's read is /cluster/deployments/all: no namespace, the stores' key of it
    expect(told).toEqual([{ url: '/cluster/deployments', state: 'ok', cluster: 'self' }])
    expect(isListForbidden('deployments')).toBe(false)
    all.stop()
  })
})
