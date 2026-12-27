// A watch socket that carries nothing for a long while is said on the page; a short break is not. No more sockets are
// opened for it than the reconnect waits open.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { DOWN_AFTER_MS, WebSocketMultiplexer } from './watchMultiplexer'
import { getWatchProblem, resetWatchProblems } from './watchProblemStore'
;(globalThis as any).window = {
  location: { protocol: 'http:', host: 'test.local' },
}

class StandInSocket {
  static OPEN = 1
  static CLOSED = 3
  static CONNECTING = 0
  static CLOSING = 2
  static made: StandInSocket[] = []

  readyState = StandInSocket.CONNECTING
  url: string
  sent: string[] = []
  closedWith: { code?: number; reason?: string } | null = null
  onmessage: ((evt: { data: string }) => void) | null = null
  onclose: ((evt?: { code?: number }) => void) | null = null
  private listeners = new Map<string, Set<(payload?: unknown) => void>>()

  constructor(url: string) {
    this.url = url
    StandInSocket.made.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close(code?: number, reason?: string) {
    this.closedWith = { code, reason }
    this.readyState = StandInSocket.CLOSED
    this.fire('close')
    this.onclose?.({ code })
  }

  addEventListener(event: string, fn: (payload?: unknown) => void) {
    const set = this.listeners.get(event) ?? new Set()
    set.add(fn)
    this.listeners.set(event, set)
  }

  removeEventListener(event: string, fn: (payload?: unknown) => void) {
    this.listeners.get(event)?.delete(fn)
  }

  private fire(event: string, payload?: unknown) {
    this.listeners.get(event)?.forEach((fn) => fn(payload))
  }

  open() {
    this.readyState = StandInSocket.OPEN
    this.fire('open')
  }

  frame(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) })
  }

  serverCloses(code?: number) {
    this.readyState = StandInSocket.CLOSED
    this.fire('close')
    this.onclose?.({ code })
  }
}

;(globalThis as any).WebSocket = StandInSocket

const pods = { type: 'REQUEST' as const, clusterId: 'default', path: '/api/v1/pods', query: 'watch=1' }
const data = { type: 'DATA', clusterId: 'default', path: '/api/v1/pods', query: 'watch=1', data: { type: 'ADDED', object: {} } }
const last = () => StandInSocket.made[StandInSocket.made.length - 1]
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

// every socket is refused as it is made, as a proxy that blocks the upgrade does
async function blocked(ms: number) {
  for (let t = 0; t < ms; t += 500) {
    if (last().readyState === StandInSocket.CONNECTING) last().serverCloses(1006)
    await wait(500)
  }
}

describe('a watch socket that stays down', () => {
  let mux: WebSocketMultiplexer
  beforeEach(() => {
    vi.useFakeTimers()
    StandInSocket.made = []
    resetWatchProblems()
    mux = new WebSocketMultiplexer()
  })
  afterEach(() => {
    mux.close()
    vi.useRealTimers()
  })

  it('is said once it has been down for DOWN_AFTER_MS, not before, and taken back by a frame', async () => {
    void mux.subscribe(pods, () => {})
    await blocked(DOWN_AFTER_MS - 1_000)
    expect(getWatchProblem()).toBeUndefined()
    await blocked(2_000)
    expect(getWatchProblem()).toBe('disconnected')
    // the reconnect waits are those of before: 1, 2, 4, 8, 16, 30 s
    expect(StandInSocket.made.length).toBeLessThanOrEqual(8)
    for (let i = 0; i < 80 && last().readyState !== StandInSocket.CONNECTING; i += 1) await wait(500)
    last().open()
    last().frame(data)
    expect(getWatchProblem()).toBeUndefined()
  })

  it('is said of a socket that opens and carries nothing', async () => {
    void mux.subscribe(pods, () => {})
    last().open()
    await wait(DOWN_AFTER_MS + 1_000)
    expect(getWatchProblem()).toBe('disconnected')
    expect(StandInSocket.made).toHaveLength(1)
  })

  it('is not said of a short break', async () => {
    void mux.subscribe(pods, () => {})
    last().open()
    last().frame(data)
    last().serverCloses(1006)
    await wait(3_000)
    last().open()
    last().frame(data)
    await wait(DOWN_AFTER_MS * 2)
    expect(getWatchProblem()).toBeUndefined()
  })

  it('is taken back when nothing is watched, and said again at once by the next list if still down', async () => {
    const listener = () => {}
    void mux.subscribe(pods, listener)
    await blocked(DOWN_AFTER_MS + 1_000)
    mux.unsubscribe(pods, listener)
    expect(getWatchProblem()).toBeUndefined()
    void mux.subscribe(pods, listener)
    await wait(10)
    expect(getWatchProblem()).toBe('disconnected')
  })
})

describe('a break that ended while nothing was watched', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    StandInSocket.made = []
    resetWatchProblems()
  })
  afterEach(() => vi.useRealTimers())

  it('is not said of the list opened long after, while its socket is still connecting', async () => {
    const mux = new WebSocketMultiplexer()
    const listener = () => {}
    void mux.subscribe(pods, listener)
    last().open()
    last().frame(data)
    last().serverCloses(1006)
    mux.unsubscribe(pods, listener)
    // the one reconnect already waiting fails, and nothing more is tried
    await wait(1_100)
    if (last().readyState === StandInSocket.CONNECTING) last().serverCloses(1006)
    await wait(600_000)
    void mux.subscribe(pods, listener)
    await wait(10)
    expect(getWatchProblem()).toBeUndefined()
    mux.close()
  })
})
