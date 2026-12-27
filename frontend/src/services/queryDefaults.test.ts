import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// react-dom with the few DOM parts it touches while nothing it renders is an element (as ClusterProvider.test.ts), and
// a window before TanStack Query loads so it runs refetchInterval
vi.hoisted(() => {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  const window = Object.assign(new EventTarget(), { document, location: { search: '', pathname: '/' }, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MutationObserver, onlineManager, QueryClient, QueryClientProvider, QueryObserver, type QueryFunction } from '@tanstack/react-query'
import type { Member } from '@/services/api'
import { askRefusedOnReturn, everyUntilRefused, MISSED_ON_RETURN_MS, mutationDefaults, queryDefaults, readTimedOnReturn, REFUSED_ON_RETURN_MS, RETURN_SPREAD_MS, retryAsAsked, retryAsAskedDelay, unlessRefused, useAskRefusedOnAccessChange } from './queryDefaults'
import { appQueryClient } from './refusedDown'
import { client } from './api/client'

// A read the cluster refused answers the same until the person's access changes. The app's defaults tried every read
// once more a second later, so a refused node list went out twice each time a screen opened it.

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: {} } })

describe('the app\'s query defaults', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const onScreen = (queryFn: QueryFunction<unknown>) => {
    const client = new QueryClient({ defaultOptions: { queries: queryDefaults } })
    return new QueryObserver(client, { queryKey: ['nodes', 'c1'], queryFn }).subscribe(() => {})
  }

  it('do not try again a read whose cluster refused the credentials, and ask it again on its timer', async () => {
    const refused = vi.fn(async () => { throw Object.assign(new Error('HTTP 502'), { response: { status: 502, data: { code: 'cluster_credentials_refused' } } }) })
    const client = new QueryClient({ defaultOptions: { queries: queryDefaults } })
    const stop = new QueryObserver(client, { queryKey: ['nodes', 'c1'], queryFn: refused, refetchInterval: everyUntilRefused(20_000) }).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    expect(refused).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(refused).toHaveBeenCalledTimes(2)
    stop()
  })

  it('do not try a refused read again, and try a read that failed otherwise once more', async () => {
    const refused = vi.fn(async () => { throw httpError(403) })
    const failed = vi.fn(async () => { throw httpError(503) })
    const stops = [onScreen(refused), onScreen(failed)]
    await vi.advanceTimersByTimeAsync(30_000)
    expect({ refused: refused.mock.calls.length, failed: failed.mock.calls.length }).toEqual({ refused: 1, failed: 2 })
    stops.forEach((stop) => stop())
  })
})

// A write names no cluster of its own: the client adds the one selected when it goes out.
describe('the app\'s write defaults', () => {
  afterEach(() => { onlineManager.setOnline(true) })

  it('are those of the app\'s client', () => {
    expect(appQueryClient().getDefaultOptions().mutations).toEqual(mutationDefaults)
  })

  it('reach the app: main.tsx takes the client that has them', async () => {
    const { readFileSync } = await import('node:fs')
    const main = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8')
    expect(main).toContain('const queryClient = appQueryClient()')
    expect(main).not.toContain('new QueryClient')
  })

  it('take a request that was answered as a connection, whatever the browser says', async () => {
    const adapter = client.defaults.adapter
    client.defaults.adapter = async (config) => ({ data: {}, status: 200, statusText: 'OK', headers: {}, config })
    onlineManager.setOnline(false)
    try {
      await client.post('/anything')
      // reads that waited for the browser's word run again
      expect(onlineManager.isOnline()).toBe(true)
    } finally {
      client.defaults.adapter = adapter
      onlineManager.setOnline(true)
    }
  })

  it('take no connection from the late answer of a request sent before the browser went offline', async () => {
    const adapter = client.defaults.adapter
    client.defaults.adapter = async (config) => {
      onlineManager.setOnline(false)
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }
    try {
      await client.post('/anything')
      expect(onlineManager.isOnline()).toBe(false)
    } finally {
      client.defaults.adapter = adapter
    }
  })

  it('fail a write pressed offline at once, and send nothing when the connection is back', async () => {
    const client = new QueryClient({ defaultOptions: { mutations: mutationDefaults } })
    const send = vi.fn(async () => { if (!onlineManager.isOnline()) throw new Error('Network Error') })
    onlineManager.setOnline(false)
    const pressed = new MutationObserver(client, { mutationFn: send }).mutate().then(() => 'sent', (e: Error) => e.message)
    expect(await Promise.race([pressed, new Promise((resolve) => setTimeout(resolve, 50, 'held'))])).toBe('Network Error')
    onlineManager.setOnline(true)
    await client.resumePausedMutations()
    expect(send).toHaveBeenCalledTimes(1)
  })
})

// A 503 with Retry-After (a session the server could not check while its database restarts) is asked again as long as
// the answers carry it, at their pace; a refusal never; anything else as retryUnlessRefused.
describe('a read asked again as its answer asks', () => {
  const failed = (status: number, headers: Record<string, string> = {}) => Object.assign(httpError(status), { response: { status, data: {}, headers } })
  it('asks again on Retry-After at any count, never a refusal, and once more anything else', () => {
    const retry = retryAsAsked(1)
    expect([
      retry(0, failed(503, { 'retry-after': '5' })),
      retry(12, failed(503, { 'retry-after': '5' })),
      retry(0, failed(403, { 'retry-after': '5' })),
      retry(0, failed(500)),
      retry(1, failed(500)),
      retry(0, failed(503)),
      retry(1, failed(503)),
    ]).toEqual([true, true, false, true, false, true, false])
  })

  it('does not try again a status that answers the same a second later, unless its answer carries Retry-After', () => {
    const retry = retryAsAsked(1, [503])
    expect([
      retry(0, failed(503)),
      retry(0, failed(503, { 'retry-after': '5' })),
      retry(9, failed(503, { 'retry-after': '5' })),
      retry(0, failed(403, { 'retry-after': '5' })),
      retry(0, failed(500)),
      retry(1, failed(500)),
      retry(0, new Error('Network Error')),
    ]).toEqual([false, true, true, false, true, false, true])
  })

  it('waits the Retry-After at least, else the growing wait up to 30 s', () => {
    expect([
      retryAsAskedDelay(0, failed(503, { 'retry-after': '5' })),
      retryAsAskedDelay(6, failed(503, { 'retry-after': '5' })),
      retryAsAskedDelay(0, failed(503, { 'retry-after': '60' })),
      retryAsAskedDelay(0, failed(500)),
      retryAsAskedDelay(3, failed(500)),
    ]).toEqual([5_000, 30_000, 60_000, 1_000, 8_000])
  })
})

describe('a timer that stops at a refusal', () => {
  it('stops once the read was refused, and keeps its pace for another failure or an answer', () => {
    const every = everyUntilRefused(60_000)
    expect([every({ state: { error: null } }), every({ state: { error: httpError(403) } }), every({ state: { error: httpError(503) } })])
      .toEqual([60_000, false, 60_000])
    expect([unlessRefused(null, 5_000), unlessRefused(httpError(403), 5_000), unlessRefused(null, false), unlessRefused(null, undefined)])
      .toEqual([5_000, false, false, false])
  })
})

// Access changed in the cluster itself (its RBAC edited with kubectl, a role made again during an upgrade) leaves
// /auth/me as it was. A refused read asks once more when the person comes back to the tab (TanStack Query's window
// focus: the tab shown again), a minute or more after the refusal, and only then; a read not refused is not asked there.
describe('the person back on the tab', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // the tab hidden and shown again; the stand-in document is never 'hidden', so the event reads as shown
  const backOnTab = async () => {
    window.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
  }
  const clientOnScreen = () => {
    const client = new QueryClient({ defaultOptions: { queries: queryDefaults } })
    client.mount()
    return client
  }

  it('asks a read refused a minute or more before once more, which then goes on its timer', async () => {
    expect(REFUSED_ON_RETURN_MS).toBe(60_000)
    let allowed = false
    const read = vi.fn(async () => {
      if (!allowed) throw httpError(403)
      return ['node-1']
    })
    const client = clientOnScreen()
    const stop = new QueryObserver(client, { queryKey: ['nodes', 'c1'], queryFn: read, refetchInterval: everyUntilRefused(60_000) }).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(30_000)
    await backOnTab()
    expect(read, 'back within the minute').toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(31_000)
    await backOnTab()
    expect(read, 'back a minute on').toHaveBeenCalledTimes(2)
    await backOnTab()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(read, 'refused again: back at once, then no timer').toHaveBeenCalledTimes(2)

    allowed = true
    await backOnTab()
    expect(read, 'allowed now: read on the same screen').toHaveBeenCalledTimes(3)
    await backOnTab()
    expect(read, 'answered: not asked on the return').toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(read, 'back on its timer').toHaveBeenCalledTimes(4)
    stop()
    client.unmount()
  })

  it('asks nothing on the return of a read that answered or failed otherwise', async () => {
    const answered = vi.fn(async () => ['node-1'])
    const failed = vi.fn(async () => { throw httpError(503) })
    const client = clientOnScreen()
    const stops = [answered, failed].map((queryFn, i) => new QueryObserver(client, { queryKey: ['read', i], queryFn }).subscribe(() => {}))
    await vi.advanceTimersByTimeAsync(120_000)
    await backOnTab()
    await vi.advanceTimersByTimeAsync(5_000)
    expect({ answered: answered.mock.calls.length, failed: failed.mock.calls.length }).toEqual({ answered: 1, failed: 2 })
    stops.forEach((stop) => stop())
    client.unmount()
  })
})

// A tab hidden pauses the timers of its reads, so what changed meanwhile shows only at the next tick. The tab shown
// again reads a timed read whose data is 30 s old or more (and stale) once, RETURN_SPREAD_MS at most after the return,
// and leaves a fresh one, a read with no timer and a function timer that answers false (a watch that answers).
describe('the tab shown again after its timers paused', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // the focus signal of TanStack Query, driven by the test: shown and hidden
  const makeFocus = () => {
    const listeners = new Set<(focused: boolean) => void>()
    return {
      subscribe: (listener: (focused: boolean) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      show: () => listeners.forEach((l) => l(true)),
      hide: () => listeners.forEach((l) => l(false)),
      count: () => listeners.size,
    }
  }
  const setup = () => {
    const client = new QueryClient({ defaultOptions: { queries: queryDefaults } })
    const focus = makeFocus()
    const undo = readTimedOnReturn(client, focus)
    return { client, focus, undo }
  }
  const random = (value: number) => vi.spyOn(Math, 'random').mockReturnValue(value)
  const reads = (...fns: Array<{ mock: { calls: unknown[] } }>) => fns.map((f) => f.mock.calls.length)

  it('reads a timed read once more when its data is old, and no other', async () => {
    const rnd = random(0)
    const { client, focus, undo } = setup()
    const timed = vi.fn(async () => ['pod-1'])
    const none = vi.fn(async () => ['pod-1'])
    const answering = vi.fn(async () => ['pod-1'])
    const stops = [
      new QueryObserver(client, { queryKey: ['timed'], queryFn: timed, refetchInterval: 120_000 }).subscribe(() => {}),
      new QueryObserver(client, { queryKey: ['none'], queryFn: none }).subscribe(() => {}),
      new QueryObserver(client, { queryKey: ['answering'], queryFn: answering, refetchInterval: () => false }).subscribe(() => {}),
    ]
    await vi.advanceTimersByTimeAsync(10_000)
    focus.show()
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS)
    expect(reads(timed, none, answering), 'data 10 s old').toEqual([1, 1, 1])

    await vi.advanceTimersByTimeAsync(MISSED_ON_RETURN_MS)
    focus.show()
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS)
    expect(reads(timed, none, answering), 'data 40 s old: the timed read only, the function timer that says false is left').toEqual([2, 1, 1])
    focus.show()
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS)
    expect(reads(timed), 'just read: not again').toEqual([2])
    stops.forEach((stop) => stop())
    undo()
    rnd.mockRestore()
  })

  it('reads a function timer that answers a number, and a read not stale yet waits for its staleTime', async () => {
    const rnd = random(0)
    const { client, focus, undo } = setup()
    const answering = vi.fn(async () => 1)
    const fresh = vi.fn(async () => 1)
    const stops = [
      new QueryObserver(client, { queryKey: ['answering'], queryFn: answering, refetchInterval: () => 120_000 }).subscribe(() => {}),
      new QueryObserver(client, { queryKey: ['fresh'], queryFn: fresh, refetchInterval: 120_000, staleTime: 90_000 }).subscribe(() => {}),
    ]
    await vi.advanceTimersByTimeAsync(40_000)
    focus.show()
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS)
    expect(reads(answering, fresh), 'data 40 s old; the second is not stale until 90 s').toEqual([2, 1])
    stops.forEach((stop) => stop())
    undo()
    rnd.mockRestore()
  })

  it('waits up to RETURN_SPREAD_MS after the return, and no longer', async () => {
    const rnd = random(0.5)
    const { client, focus, undo } = setup()
    const timed = vi.fn(async () => 1)
    const stop = new QueryObserver(client, { queryKey: ['timed'], queryFn: timed, refetchInterval: 120_000 }).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(40_000)
    focus.show()
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS / 2 - 1)
    expect(reads(timed), 'before its turn').toEqual([1])
    await vi.advanceTimersByTimeAsync(1)
    expect(reads(timed), 'at its turn').toEqual([2])
    stop()
    undo()
    rnd.mockRestore()
  })

  it('does not read when the tab is hidden again before its turn, and reads once for a tab shown several times', async () => {
    const rnd = random(0.5)
    const { client, focus, undo } = setup()
    const timed = vi.fn(async () => 1)
    const stop = new QueryObserver(client, { queryKey: ['timed'], queryFn: timed, refetchInterval: 120_000 }).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(40_000)
    focus.show()
    await vi.advanceTimersByTimeAsync(1_000)
    focus.hide()
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS * 2)
    expect(reads(timed), 'hidden before its turn').toEqual([1])

    focus.show()
    focus.show()
    focus.show()
    await vi.advanceTimersByTimeAsync(RETURN_SPREAD_MS)
    expect(reads(timed), 'shown three times').toEqual([2])
    stop()
    undo()
    rnd.mockRestore()
  })

  it('leaves everything else on the return to TanStack Query: a read refused a minute before asks at once, and undoing stops the listener', async () => {
    const rnd = random(0.5)
    const { client, focus, undo } = setup()
    expect(focus.count()).toBe(1)
    expect(queryDefaults.refetchOnWindowFocus, 'no delay on the focus signal itself').toBe(askRefusedOnReturn)
    undo()
    expect(focus.count()).toBe(0)
    client.clear()
    rnd.mockRestore()
  })
})

// The person's access changes (an access request approved, an admin's edit): the next answer of /auth/me differs, and
// each read on screen that was refused asks once more; one that now answers goes back on its timer.
describe('a change of the person\'s access', () => {
  const container = {
    nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: document, addEventListener() {}, removeEventListener() {}, childNodes: [], firstChild: null,
  } as unknown as HTMLElement
  let root: Root | null = null
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = null
    vi.useRealTimers()
  })

  const member = (namespaces: string[], extra: Partial<Member> = {}): Member => ({
    id: 'u1', name: 'u1', role: { id: 2, name: 'Member', permissions: [] }, created_at: '', updated_at: '',
    cluster_roles: { c1: 'Read' }, cluster_namespaces: { c1: namespaces }, ...extra,
  })
  function Probe({ me }: { me: Member | undefined }) {
    useAskRefusedOnAccessChange(me)
    return null
  }

  async function screen() {
    let allowed = false
    const read = vi.fn(async () => {
      if (!allowed) throw httpError(403)
      return ['node-1']
    })
    const client = new QueryClient({ defaultOptions: { queries: queryDefaults } })
    const stop = new QueryObserver(client, { queryKey: ['nodes', 'c1'], queryFn: read, refetchInterval: everyUntilRefused(60_000) }).subscribe(() => {})
    root = createRoot(container)
    const show = async (me: Member | undefined) => {
      await act(async () => { root!.render(createElement(QueryClientProvider, { client }, createElement(Probe, { me }))) })
      await vi.advanceTimersByTimeAsync(0)
    }
    return { read, stop, show, allow: () => { allowed = true } }
  }

  it('asks a refused read once more, which then goes on its timer', async () => {
    const s = await screen()
    await s.show(member(['web']))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(s.read).toHaveBeenCalledTimes(1)

    s.allow()
    await s.show(member(['web', 'api']))
    expect(s.read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(s.read).toHaveBeenCalledTimes(3)
    s.stop()
  })

  it('asks nothing on the first answer, nor on one with the same access', async () => {
    const s = await screen()
    await s.show(undefined)
    await s.show(member(['web']))
    await s.show(member(['web'], { last_login_at: '2026-11-17T04:00:00Z' }))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(s.read).toHaveBeenCalledTimes(1)
    s.stop()
  })
})
