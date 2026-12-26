import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// The log view's hook opens at most one stream for what it shows, closes it when anything it reads changes or the screen
// goes (nothing is left reading), holds lines apart while paused, tells a stream that stopped why, and never turns a
// failure into "no logs". EventSource is the test's own.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'c1' }))

import { api } from '@/services/api'
import { SESSION_ENDED_EVENT } from '@/services/auth'
import { liveSessionEndText } from '@/utils/liveSessionEnd'
import { STREAM_LIMIT_EVENT, followLimitText } from '@/utils/serverShutdown'
import { useLogView, type LogViewInput } from './useLogView'

class FakeEventSource {
  static CLOSED = 2
  static opened: FakeEventSource[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string; lastEventId: string }) => void) | null = null
  private listeners = new Map<string, ((e: { data?: string }) => void)[]>()
  constructor(public url: string) {
    FakeEventSource.opened.push(this)
  }
  addEventListener(name: string, fn: (e: { data?: string }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn])
  }
  close() {
    this.readyState = FakeEventSource.CLOSED
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  line(data: string) {
    this.onmessage?.({ data, lastEventId: '' })
  }
  fire(name: string, data?: string) {
    for (const fn of this.listeners.get(name) ?? []) fn({ data })
  }
  drop() {
    this.readyState = 0
    this.fire('error')
  }
}

beforeEach(() => {
  FakeEventSource.opened = []
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.useFakeTimers()
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const tr = (_k: string, fb: string) => fb
const base: LogViewInput = { namespace: 'shop', pod: 'web-0', container: 'app', mode: 'follow', previous: false, tailLines: 100, sinceSeconds: 0, enabled: true, again: 0, tr }
const open = (input: Partial<LogViewInput> = {}) => {
  const box = { input: { ...base, ...input } }
  const render = () => fakeRender(() => useLogView(box.input))
  return { box, render, view: render() }
}
const alive = () => FakeEventSource.opened.filter((es) => es.readyState !== FakeEventSource.CLOSED)
const stamp = (n: number) => `2026-12-19T10:00:0${n}.000000000Z`

describe('the streams a log view opens', () => {
  it('opens one for the pod and container, and closes it when the container changes or the screen goes', () => {
    const { box, render } = open()
    expect(FakeEventSource.opened.map((es) => es.url)).toEqual(['/api/v1/cluster/namespaces/shop/pods/web-0/logs/stream?container=app&tail_lines=100&cluster=c1'])
    box.input = { ...box.input, container: 'sidecar' }
    render()
    expect(FakeEventSource.opened).toHaveLength(2)
    expect(alive()).toHaveLength(1)
    expect(new URL(alive()[0].url, 'http://x').searchParams.get('container')).toBe('sidecar')
    fakeUnmount()
    expect(alive()).toHaveLength(0)
  })

  it('opens nothing while not enabled, and nothing without a container', () => {
    open({ enabled: false })
    open({ container: '' })
    expect(FakeEventSource.opened).toHaveLength(0)
  })

  it('leaves no stream open for a workload\'s merged log once the screen is closed or another workload is shown', () => {
    const { box, render } = open({ pod: undefined, workload: { kind: 'Deployment', name: 'web' } })
    expect(FakeEventSource.opened[0].url).toContain('/workloads/Deployment/web/logs/stream?container=app')
    box.input = { ...box.input, workload: { kind: 'Deployment', name: 'api' } }
    render()
    expect(alive()).toHaveLength(1)
    expect(alive()[0].url).toContain('/workloads/Deployment/api/')
    fakeUnmount()
    expect(alive()).toHaveLength(0)
  })

  it('keeps a pod change from leaving the first pod\'s stream open', () => {
    const { box, render } = open()
    box.input = { ...box.input, pod: 'web-1' }
    render()
    expect(alive().map((es) => es.url)).toEqual([expect.stringContaining('/pods/web-1/')])
  })
})

describe('the lines of a followed log', () => {
  it('puts them on the screen in batches, with the stamp taken off the text', () => {
    const { render } = open()
    const es = FakeEventSource.opened[0]
    es.open()
    es.line(`${stamp(1)} one`)
    es.line(`${stamp(2)} two`)
    expect(render().store.rows).toHaveLength(0)
    vi.advanceTimersByTime(250)
    expect(render().store.rows.map((r) => [r.stamp, r.text])).toEqual([[stamp(1), 'one'], [stamp(2), 'two']])
  })

  it('holds the lines that come while paused and shows them on resume', () => {
    const { render } = open()
    const es = FakeEventSource.opened[0]
    es.open()
    es.line(`${stamp(1)} one`)
    vi.advanceTimersByTime(250)
    render().pause()
    es.line(`${stamp(2)} two`)
    vi.advanceTimersByTime(250)
    let view = render()
    expect(view.paused).toBe(true)
    expect(view.store.rows).toHaveLength(1)
    expect(view.store.pending).toHaveLength(1)
    view.resume()
    view = render()
    expect(view.store.rows.map((r) => r.text)).toEqual(['one', 'two'])
    expect(view.paused).toBe(false)
  })

  it('merges the pods of a workload: names by index, each line with its pod, a pod that failed says why', () => {
    const { render } = open({ pod: undefined, workload: { kind: 'Deployment', name: 'web' } })
    const es = FakeEventSource.opened[0]
    es.open()
    es.fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'web-a' }, { i: 1, name: 'web-b' }], total: 34, all: ['web-a', 'web-b', 'web-c'] }))
    es.line(`0 1 ${stamp(1)} from a`)
    es.line(`1 1 ${stamp(2)} from b`)
    es.fire('pod', JSON.stringify({ i: 1, state: 'failed', reason: 'container app is not available' }))
    vi.advanceTimersByTime(250)
    const view = render()
    expect(view.podNames).toEqual(['web-a', 'web-b'])
    expect(view.total).toBe(34)
    expect(view.allPods).toEqual(['web-a', 'web-b', 'web-c'])
    expect(view.store.rows.map((r) => [r.pod, r.text])).toEqual([[0, 'from a'], [1, 'from b']])
    expect(view.podEnds['web-b']).toEqual({ i: 1, state: 'failed', reason: 'container app is not available' })
  })

  it('says nothing of a cut in the log of one pod, which goes on right after its last line', () => {
    const { render } = open()
    const es = FakeEventSource.opened[0]
    es.open()
    es.line(`${stamp(1)} one`)
    vi.advanceTimersByTime(250)
    es.drop()
    es.open()
    es.line(`${stamp(2)} two`)
    vi.advanceTimersByTime(250)
    expect(render().store.rows.map((r) => r.text)).toEqual(['one', 'two'])
  })

  it('says the connection of a merged log was cut where it was, before the first new line, and drops what the server read again', () => {
    const { render } = open({ pod: undefined, workload: { kind: 'Deployment', name: 'web' } })
    const es = FakeEventSource.opened[0]
    const pods = JSON.stringify({ pods: [{ i: 0, name: 'web-a' }], total: 1, all: ['web-a'] })
    es.open()
    es.fire('pods', pods)
    es.line(`0 1 ${stamp(1)} one`)
    es.line(`0 1 ${stamp(2)} two`)
    vi.advanceTimersByTime(250)
    es.drop()
    es.open()
    es.fire('pods', pods)
    es.line(`0 1 ${stamp(2)} two`)
    es.line(`0 1 ${stamp(3)} three`)
    vi.advanceTimersByTime(250)
    const rows = render().store.rows
    expect(rows.map((r) => r.text)).toEqual(['one', 'two', expect.stringContaining('The connection was cut'), 'three'])
    expect(rows[2].pod).toBe(-1)
  })
})

describe('a stream that stops', () => {
  it('closes at a cap and says whose, keeping the lines', () => {
    const { render } = open()
    const es = FakeEventSource.opened[0]
    es.open()
    es.line(`${stamp(1)} one`)
    es.fire(STREAM_LIMIT_EVENT, 'followed_log_limit')
    vi.advanceTimersByTime(250)
    const view = render()
    expect(es.readyState).toBe(FakeEventSource.CLOSED)
    expect(view.stopped).toBe(followLimitText(tr))
    expect(view.store.rows).toHaveLength(1)
  })

  it('reads the session\'s end apart from the cap', () => {
    const { render } = open()
    const es = FakeEventSource.opened[0]
    es.fire(SESSION_ENDED_EVENT, 'session_signed_out')
    expect(es.readyState).toBe(FakeEventSource.CLOSED)
    expect(render().stopped).toBe(liveSessionEndText(tr, 'session_signed_out'))
  })

  it('tells a workload whose pods could not be listed the cluster\'s words, never an empty log', () => {
    const { render } = open({ pod: undefined, workload: { kind: 'Deployment', name: 'web' } })
    const es = FakeEventSource.opened[0]
    es.open()
    es.fire('refused', JSON.stringify({ status: 403, reason: 'pods is forbidden: cannot list pods in namespace "shop"' }))
    const view = render()
    expect(es.readyState).toBe(FakeEventSource.CLOSED)
    expect(view.phase).toBe('refused')
    expect(view.reason).toBe('pods is forbidden: cannot list pods in namespace "shop"')
  })

  it('is failed, not empty, when the stream is refused before it opens', () => {
    const { render } = open()
    const es = FakeEventSource.opened[0]
    es.readyState = FakeEventSource.CLOSED
    es.fire('error')
    expect(render().phase).toBe('failed')
  })

  it('ends with the server\'s finish event once no pod is followed', () => {
    const { render } = open({ pod: undefined, workload: { kind: 'Job', name: 'nightly' } })
    const es = FakeEventSource.opened[0]
    es.open()
    es.fire('finish', '{"reason":"x"}')
    expect(es.readyState).toBe(FakeEventSource.CLOSED)
    expect(render().phase).toBe('ended')
  })
})

describe('a one-time read', () => {
  it('asks for the previous container, the period and the times, and shows the lines', async () => {
    const read = vi.spyOn(api, 'getPodLogs').mockResolvedValue(`${stamp(1)} before restart\n${stamp(2)} boom\n`)
    const { render } = open({ mode: 'once', previous: true, sinceSeconds: 900, tailLines: 500 })
    expect(read).toHaveBeenCalledWith('shop', 'web-0', 'app', 500, true, { sinceSeconds: 900, timestamps: true })
    expect(FakeEventSource.opened).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(0)
    const view = render()
    expect(view.store.rows.map((r) => r.text)).toEqual(['before restart', 'boom'])
    expect(view.phase).toBe('ended')
  })

  it('says why a read failed instead of showing no logs', async () => {
    vi.spyOn(api, 'getPodLogs').mockRejectedValue(Object.assign(new Error('x'), { response: { status: 400, data: { detail: 'previous terminated container "app" not found' } } }))
    const { render } = open({ mode: 'once', previous: true })
    await vi.advanceTimersByTimeAsync(0)
    const view = render()
    expect(view.phase).toBe('failed')
    expect(view.reason).toContain('previous terminated container')
    expect(view.store.rows).toHaveLength(0)
  })

  it('drops the answer of a read made for another container', async () => {
    let answer: (v: string) => void = () => {}
    vi.spyOn(api, 'getPodLogs').mockImplementationOnce(() => new Promise<string>((r) => { answer = r })).mockResolvedValueOnce(`${stamp(1)} sidecar line`)
    const { box, render } = open({ mode: 'once' })
    box.input = { ...box.input, container: 'sidecar' }
    render()
    answer(`${stamp(1)} app line`)
    await vi.advanceTimersByTimeAsync(0)
    expect(render().store.rows.map((r) => r.text)).toEqual(['sidecar line'])
  })
})

describe('a followed log the browser holds back', () => {
  const over = (protocol: string) => vi.stubGlobal('performance', { getEntriesByType: () => [{ nextHopProtocol: protocol }] })

  it('says so over HTTP/1.1 once it has not opened for 10 seconds, and no longer once it opens', () => {
    over('http/1.1')
    const { render, view } = open()
    expect(view.waiting).toBe(false)
    vi.advanceTimersByTime(10_000)
    expect(render().waiting).toBe(true)
    FakeEventSource.opened[0].open()
    expect(render().waiting).toBe(false)
  })

  it('says nothing over HTTP/2, or of a log that opened in time', () => {
    over('h2')
    const h2 = open()
    vi.advanceTimersByTime(60_000)
    expect(h2.render().waiting).toBe(false)
    fakeUnmount()
    over('http/1.1')
    const { render } = open()
    FakeEventSource.opened.at(-1)!.open()
    vi.advanceTimersByTime(60_000)
    expect(render().waiting).toBe(false)
  })
})
