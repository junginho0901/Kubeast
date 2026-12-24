import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// Findings of the independent review of the log view (12-20): a finished container, a failed start, a merged log that
// reconnects with its pods in another order, the notes of the view kept out of what the chat is told, and what a full
// view costs to draw.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'c1' }))

import { useLogView, type LogViewInput } from './useLogView'
import { LOG_KEPT, addRows, emptyStore, shownTail } from './logRows'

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
  // only the timers the view sets: the clock that times the work stays the machine's
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const tr = (_k: string, fb: string) => fb
const base: LogViewInput = { namespace: 'shop', pod: 'web-0', container: 'app', mode: 'follow', previous: false, tailLines: 100, sinceSeconds: 0, enabled: true, again: 0, tr }
const start = (input: Partial<LogViewInput> = {}) => {
  const merged = { ...base, ...input }
  const render = () => fakeRender(() => useLogView(merged))
  render()
  return render
}
const st = (n: number) => `2026-12-19T10:00:0${n}.000000000Z`

describe('R2: a container that has finished', () => {
  it('says the log ended once when the server ends it, and does not open it again', () => {
    const render = start()
    const es = FakeEventSource.opened[0]
    es.open()
    es.line(`${st(1)} real line`)
    es.fire('finish', '{"reason":"ended"}')
    vi.advanceTimersByTime(250)
    const view = render()
    expect(es.readyState).toBe(FakeEventSource.CLOSED)
    expect(view.phase).toBe('ended')
    expect(view.note).toContain('The log ended')
    expect(view.store.rows.map((r) => r.text)).toEqual(['real line'])
  })

  it('writes no cut note when a connection comes back with nothing new, and one when a new line follows it', () => {
    const render = start({ pod: undefined, workload: { kind: 'Deployment', name: 'web' } })
    const es = FakeEventSource.opened[0]
    es.open()
    es.line(`0 1 ${st(1)} one`)
    vi.advanceTimersByTime(250)
    for (let i = 0; i < 5; i++) {
      es.drop()
      es.open()
      es.line(`0 1 ${st(1)} one`)
      vi.advanceTimersByTime(250)
    }
    expect(render().store.rows.filter((r) => r.pod < 0)).toHaveLength(0)
    es.drop()
    es.open()
    es.line(`0 1 ${st(1)} one`)
    es.line(`0 1 ${st(2)} two`)
    vi.advanceTimersByTime(250)
    const rows = render().store.rows
    expect(rows.map((r) => (r.pod < 0 ? 'CUT' : r.text))).toEqual(['one', 'CUT', 'two'])
  })

  it('keeps the view\'s own notes out of what the chat is told', () => {
    const rows = addRows(emptyStore(), [
      { pod: 0, name: 'web-0', stamp: '-', text: 'real line' },
      { pod: -1, name: '', stamp: '-', text: 'The connection was cut' },
    ]).rows
    expect(shownTail(rows, false)).toBe('real line')
  })
})

describe('Y10: what the chat is told of a merged log', () => {
  it('names the pod of each line, as the screen does', () => {
    const rows = addRows(emptyStore(), [
      { pod: 0, name: 'web-a', stamp: '-', text: 'from a' },
      { pod: 1, name: 'web-b', stamp: '-', text: 'from b' },
    ]).rows
    expect(shownTail(rows, false, (r) => `[${r.name.slice(-1)}]`)).toBe('[a] from a\n[b] from b')
  })
})

describe('Y1: a stream that could not start says why', () => {
  it('keeps the server\'s words while nothing is shown and drops them once lines come', () => {
    const render = start()
    const es = FakeEventSource.opened[0]
    es.open()
    es.fire('error', 'container "app" in pod "web-0" is waiting to start: trying and failing to pull image')
    expect(render().reason).toContain('waiting to start')
    es.line(`${st(1)} it started`)
    vi.advanceTimersByTime(250)
    expect(render().reason).toBeNull()
  })
})

describe('Y2: a merged log that reconnects with its pods in another order', () => {
  it('keeps each line under the pod that wrote it, and each failure under its pod', () => {
    const render = start({ pod: undefined, workload: { kind: 'Deployment', name: 'web' } })
    const es = FakeEventSource.opened[0]
    es.open()
    es.fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'web-a' }, { i: 1, name: 'web-b' }, { i: 2, name: 'web-c' }], total: 3, all: [] }))
    es.line(`0 1 ${st(1)} written by web-a`)
    es.fire('pod', JSON.stringify({ i: 1, state: 'failed', reason: 'web-b is gone' }))
    vi.advanceTimersByTime(250)
    es.drop()
    es.open()
    es.fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'web-c' }, { i: 1, name: 'web-a' }], total: 2, all: [] }))
    vi.advanceTimersByTime(250)
    const view = render()
    expect(view.podNames).toEqual(['web-c', 'web-a'])
    expect(view.store.rows.filter((r) => r.pod >= 0).map((r) => `[${r.name}] ${r.text}`)).toEqual(['[web-a] written by web-a'])
    expect(Object.entries(view.podEnds).map(([name, e]) => `${name}: ${e.reason}`)).toEqual(['web-b: web-b is gone'])
  })
})

describe('Y7: what a full view costs', () => {
  it('builds, filters and tells 5,000 lines a batch within a few milliseconds', () => {
    let store = emptyStore()
    const batch = Array.from({ length: 25 }, (_, i) => ({ pod: 0, name: 'web-0', stamp: `2026-12-19T10:00:00.${String(i).padStart(9, '0')}Z`, text: `level=info line ${i} with some words to make it a line` }))
    for (let i = 0; i < LOG_KEPT / 25; i++) store = addRows(store, batch)
    // the clock of the machine, not the test's: fake timers move performance.now
    const ms = () => Number(process.hrtime.bigint()) / 1e6
    const t0 = ms()
    for (let i = 0; i < 40; i++) {
      store = addRows(store, batch)
      shownTail(store.rows, false)
    }
    const per = (ms() - t0) / 40
    // 100 lines a second come as batches of 25 four times a second: the state work of one batch at 5,000 lines
    console.info(`state work of one 25-line batch at ${LOG_KEPT} lines: ${per.toFixed(3)} ms`)
    expect(store.rows).toHaveLength(LOG_KEPT)
    expect(per).toBeLessThan(10)
  })
})
