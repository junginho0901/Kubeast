import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver, focusManager } from '@tanstack/react-query'
import { followList } from './useKubeWatchList'
import { watchMultiplexer } from './watchMultiplexer'
import { setCurrentClusterRef } from './clusterRef'
import { firstRowsOn, rowsFirst } from './firstRows'

// Review test (v0.8.4 H-8). A RESYNC's read waits until a hidden tab shows again (useKubeWatchList resyncReads: "a hidden
// tab, which draws nothing, reads once it shows again"), so a restart that sends every socket a RESYNC is read by the
// tabs people look at. rowsFirst says an open list's read after a RESYNC "waits as that RESYNC's read would", but a turn
// with no rows (ROWS_NONE: off, big, failed, …) or none in its time reads after the spread alone, in a hidden tab too.

const listKey = ['workloads', 'deployments', 'demo']
const path = '/apis/apps/v1/namespaces/demo/deployments'
const row = (name: string) => ({ name, namespace: 'demo', status: 'Available' })
const frame = (type: string, extra: object = {}) => ({ type, clusterId: 'self', path, query: 'watch=1', ...extra })
const on = { prometheus: { enabled: true }, sharedWatch: { firstRows: true } }

describe('review: a list in a hidden tab after a RESYNC', () => {
  let listener: ((message: unknown) => void) | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    setCurrentClusterRef('self')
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
    focusManager.setFocused(undefined)
    vi.useRealTimers()
    vi.restoreAllMocks()
    setCurrentClusterRef('')
  })

  function open(switchOn: boolean) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (switchOn) client.setQueryData(['cluster-features', 'self'], on)
    let reads = 0
    const get = vi.fn(async () => {
      reads += 1
      return [row(`read-${reads}`)]
    })
    const observer = new QueryObserver(client, { queryKey: listKey, queryFn: rowsFirst(get) })
    const stopObserver = observer.subscribe(() => {})
    const stopList = followList(client, { clusterId: 'self', paths: [path], query: 'watch=1', queryKey: listKey, firstRows: firstRowsOn(client) })
    return {
      get,
      send: (message: unknown) => listener!(message),
      stop: () => {
        stopList()
        stopObserver()
      },
    }
  }

  it.each([
    ['switch off (v0.8.3): a RESYNC', false],
    ['switch on: a RESYNC whose turn sends no rows (ROWS_NONE off)', true],
  ])('%s in a hidden tab reads once the tab shows, not before', async (_name, switchOn) => {
    const list = open(switchOn)
    await vi.advanceTimersByTimeAsync(0)
    if (switchOn) {
      list.send(frame('RESYNC', { n: 1, data: { rows: true } }))
      list.send(frame('ROWS', { n: 1, data: [row('web')] }))
      list.send(frame('ROWS_END', { n: 1, data: { count: 1 } }))
      await vi.advanceTimersByTimeAsync(0)
    }
    const before = list.get.mock.calls.length

    focusManager.setFocused(false)
    if (switchOn) {
      list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
      list.send(frame('ROWS_NONE', { n: 2, data: { reason: 'off' } }))
    } else {
      list.send(frame('RESYNC'))
    }
    await vi.advanceTimersByTimeAsync(60_000)
    // hidden: nothing drawn, nothing read
    expect(list.get).toHaveBeenCalledTimes(before)

    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(list.get).toHaveBeenCalledTimes(before + 1)
    list.stop()
  })
})
