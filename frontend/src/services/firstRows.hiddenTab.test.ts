import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver, focusManager } from '@tanstack/react-query'
import { followList } from './useKubeWatchList'
import { watchMultiplexer } from './watchMultiplexer'
import { setCurrentClusterRef } from './clusterRef'
import { FIRST_ROWS_WAIT_MS, firstRowsOn, rowsFirst } from './firstRows'

// A RESYNC's read waits until a hidden tab shows again (useKubeWatchList resyncReads: "a hidden tab, which draws nothing,
// reads once it shows again"), so a restart that sends every socket a RESYNC is read by the tabs people look at. An open
// list's read after a RESYNC whose turn sends no rows (ROWS_NONE: off, big, failed, …) or none in its time waits the same
// way, the rows on screen staying until then; the list is not left reading while the tab is hidden.

const listKey = ['workloads', 'deployments', 'demo']
const path = '/apis/apps/v1/namespaces/demo/deployments'
const row = (name: string) => ({ name, namespace: 'demo', status: 'Available' })
const names = (rows: unknown) => (rows as { name: string }[] | undefined)?.map((one) => one.name)
const frame = (type: string, extra: object = {}) => ({ type, clusterId: 'self', path, query: 'watch=1', ...extra })
const on = { prometheus: { enabled: true }, sharedWatch: { firstRows: true } }

describe('a list in a hidden tab after a RESYNC', () => {
  let listener: ((message: unknown) => void) | undefined
  // every list a test opens stops after it, also one whose test failed part way: the lists of a query share one follow
  let stops: (() => void)[]

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    setCurrentClusterRef('self')
    listener = undefined
    stops = []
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
    for (const stop of stops) stop()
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
    stops.push(stopList, stopObserver)
    const send = (message: unknown) => listener!(message)
    return {
      client,
      get,
      rows: () => client.getQueryData(listKey),
      send,
      // the list opens with the rows of turn 1
      opened: async () => {
        await vi.advanceTimersByTimeAsync(0)
        send(frame('RESYNC', { n: 1, data: { rows: true } }))
        send(frame('ROWS', { n: 1, data: [row('web')] }))
        send(frame('ROWS_END', { n: 1, data: { count: 1 } }))
        await vi.advanceTimersByTimeAsync(0)
      },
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

  it('a shown tab reads after the spread alone, as before', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(true)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    list.send(frame('ROWS_NONE', { n: 2, data: { reason: 'big' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.get).toHaveBeenCalledTimes(1)
    expect(names(list.rows())).toEqual(['read-1'])
    list.stop()
  })

  it('a hidden tab keeps the rows on screen and is not left reading until it shows', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(false)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    list.send(frame('ROWS_NONE', { n: 2, data: { reason: 'failed' } }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(names(list.rows())).toEqual(['web'])
    expect(list.client.getQueryState(listKey)?.fetchStatus).toBe('idle')
    expect(list.get).not.toHaveBeenCalled()

    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(list.get).toHaveBeenCalledTimes(1)
    expect(names(list.rows())).toEqual(['read-1'])
    list.stop()
  })

  it('a hidden tab whose turn brings no rows in its time reads once it shows', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(false)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    await vi.advanceTimersByTimeAsync(FIRST_ROWS_WAIT_MS + 60_000)
    expect(list.get).not.toHaveBeenCalled()
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(list.get).toHaveBeenCalledTimes(1)
    list.stop()
  })

  it('a hidden tab reads once when it shows, however many turns brought no rows', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(false)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    list.send(frame('ROWS_NONE', { n: 2, data: { reason: 'off' } }))
    await vi.advanceTimersByTimeAsync(0)
    list.send(frame('RESYNC', { n: 3, data: { rows: true } }))
    list.send(frame('ROWS_NONE', { n: 3, data: { reason: 'off' } }))
    await vi.advanceTimersByTimeAsync(60_000)
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.get).toHaveBeenCalledTimes(1)
    list.stop()
  })

  it('a hidden tab takes the rows that come and reads nothing, also once it shows', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(false)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    list.send(frame('ROWS', { n: 2, data: [row('api'), row('web')] }))
    list.send(frame('ROWS_END', { n: 2, data: { count: 2 } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(names(list.rows())).toEqual(['api', 'web'])
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.get).not.toHaveBeenCalled()
    list.stop()
  })

  it('a hidden tab whose read waits to show takes the rows of a later turn and reads nothing once it shows', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(false)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    list.send(frame('ROWS_NONE', { n: 2, data: { reason: 'off' } }))
    await vi.advanceTimersByTimeAsync(0)
    list.send(frame('RESYNC', { n: 3, data: { rows: true } }))
    list.send(frame('ROWS', { n: 3, data: [row('api'), row('web')] }))
    list.send(frame('ROWS_END', { n: 3, data: { count: 2 } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(names(list.rows())).toEqual(['api', 'web'])
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.get).not.toHaveBeenCalled()
    list.stop()
  })

  it('a hidden tab whose read waits to show and whose later turn is refused reads once, not again once it shows', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(false)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    list.send(frame('ROWS_NONE', { n: 2, data: { reason: 'off' } }))
    await vi.advanceTimersByTimeAsync(0)
    list.send(frame('RESYNC', { n: 3, data: { rows: true } }))
    await vi.advanceTimersByTimeAsync(0)
    list.send(frame('ERROR', { error: { reason: 'grant' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.get).toHaveBeenCalledTimes(1)
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.get).toHaveBeenCalledTimes(1)
    list.stop()
  })

  it('a list gone before its hidden tab shows reads nothing', async () => {
    const list = open(true)
    await list.opened()
    focusManager.setFocused(false)
    list.send(frame('RESYNC', { n: 2, data: { rows: true } }))
    list.send(frame('ROWS_NONE', { n: 2, data: { reason: 'off' } }))
    await vi.advanceTimersByTimeAsync(0)
    list.stop()
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list.get).not.toHaveBeenCalled()
  })

  it('a first list reads at once in a hidden tab, as before', async () => {
    focusManager.setFocused(false)
    const list = open(true)
    await vi.advanceTimersByTimeAsync(0)
    list.send(frame('ROWS_NONE', { data: { reason: 'nohub' } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(list.get).toHaveBeenCalledTimes(1)
    expect(names(list.rows())).toEqual(['read-1'])
    list.stop()
  })
})
