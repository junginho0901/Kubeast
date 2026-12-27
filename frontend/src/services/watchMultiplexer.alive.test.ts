// The watch socket's wait for the server's frames: a socket asks for ALIVE frames (alive=1), and once its server sends
// them a socket that hears nothing for ALIVE_BEATS of the beat they name (QUIET_MS when they name none), or nothing
// within FIRST_FRAME_MS of opening, is let go and another opened. A server that does not send them (its first frame is
// something else) leaves the open sockets as they were. A socket not open within OPEN_MS is let go whatever its server.
// An open socket that carries no frame at all, ALIVE included, within SILENT_OPEN_MS is silent, which the lists waiting for
// their first rows hear; a watch whose last frame was an ERROR is refused until another frame of it.
// Runs in node with a stand-in WebSocket, as watchMultiplexer.test.ts does.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ALIVE_BEATS, FIRST_FRAME_MS, OPEN_MS, QUIET_MS, SILENT_OPEN_MS, WebSocketMultiplexer } from './watchMultiplexer'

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

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

const pods = { type: 'REQUEST' as const, clusterId: 'default', path: '/api/v1/pods', query: 'watch=1' }
// a server that sends its frame with each ping and names no beat, and one that names its beat
const alive = { type: 'ALIVE', path: '', query: '' }
const BEAT_MS = 10_000
const beat = { ...alive, everyMs: BEAT_MS }
const data = { type: 'DATA', clusterId: 'default', path: '/api/v1/pods', query: 'watch=1', data: { type: 'ADDED', object: {} } }

// A socket opened for one subscription, the listener it calls, and the stand-in behind it.
async function opened(mux: WebSocketMultiplexer, listener = vi.fn()) {
  const asked = mux.subscribe(pods, listener)
  await flush()
  const socket = StandInSocket.made[StandInSocket.made.length - 1]
  socket.open()
  await asked
  return { socket, listener }
}

// The next socket the multiplexer opens by itself, opened, within the longest first waits (1 s, 2 s, then 4 s).
async function nextSocket(after: StandInSocket) {
  for (let waited = 0; waited < 8_000 && StandInSocket.made[StandInSocket.made.length - 1] === after; waited += 250) {
    vi.advanceTimersByTime(250)
    await flush()
  }
  const socket = StandInSocket.made[StandInSocket.made.length - 1]
  expect(socket, 'a new socket after the one let go').not.toBe(after)
  socket.open()
  await flush()
  return socket
}

describe('the watch socket waits for the frames of a server that sends ALIVE', () => {
  beforeEach(() => {
    StandInSocket.made = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('asks for ALIVE frames in its address', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    expect(new URL(socket.url).searchParams.get('alive')).toBe('1')
    mux.close()
  })

  it('lets a socket go after QUIET_MS with no frame once its server sent ALIVE, opens another and asks again', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket, listener } = await opened(mux)
    socket.frame(alive)
    socket.frame(data)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0][0].type).toBe('DATA')

    vi.advanceTimersByTime(QUIET_MS - 1)
    socket.frame(alive) // each frame starts the wait again
    vi.advanceTimersByTime(QUIET_MS - 1)
    expect(socket.closedWith).toBeNull()
    vi.advanceTimersByTime(1)
    expect(socket.closedWith?.code).toBe(4408)
    expect(listener).toHaveBeenCalledTimes(1) // ALIVE reaches no listener

    const again = await nextSocket(socket)
    expect(again.sent.map((s) => JSON.parse(s))).toEqual([{ ...pods, resync: true }])
    mux.close()
  })

  it('lets a new socket go when its first frame does not come within FIRST_FRAME_MS, once the server sent ALIVE', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    socket.frame(alive)
    socket.serverCloses(1001)

    const second = await nextSocket(socket)
    vi.advanceTimersByTime(FIRST_FRAME_MS - 1)
    expect(second.closedWith).toBeNull()
    vi.advanceTimersByTime(1)
    expect(second.closedWith?.code).toBe(4408)

    const third = await nextSocket(second)
    third.frame(alive)
    vi.advanceTimersByTime(FIRST_FRAME_MS + 1)
    expect(third.closedWith).toBeNull() // its first frame came; the next may take QUIET_MS
    mux.close()
  })

  it('leaves a quiet socket open when its server sends no ALIVE frame (its first frame is something else)', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    socket.frame(data)
    vi.advanceTimersByTime(10 * QUIET_MS)
    expect(socket.closedWith).toBeNull()
    expect(StandInSocket.made).toHaveLength(1)
    mux.close()
  })

  it('stops waiting for a server that no longer sends ALIVE frames (a rollback to a server without them)', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    socket.frame(alive)
    socket.serverCloses(1001)

    const older = await nextSocket(socket)
    older.frame(data)
    vi.advanceTimersByTime(10 * QUIET_MS)
    expect(older.closedWith).toBeNull()
    expect(StandInSocket.made).toHaveLength(2)
    mux.close()
  })

  it('leaves a first socket with no frame at all open: nothing yet says its server sends them', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    vi.advanceTimersByTime(10 * QUIET_MS)
    expect(socket.closedWith).toBeNull()
    expect(StandInSocket.made).toHaveLength(1)
    mux.close()
  })

  it('lets a socket go after ALIVE_BEATS of the beat its server names with no frame, opens another and asks again', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    socket.frame(beat)
    socket.frame(data)

    vi.advanceTimersByTime(ALIVE_BEATS * BEAT_MS - 1)
    expect(socket.closedWith).toBeNull()
    socket.frame(beat) // each frame starts the wait again
    vi.advanceTimersByTime(ALIVE_BEATS * BEAT_MS - 1)
    expect(socket.closedWith).toBeNull()
    vi.advanceTimersByTime(1)
    expect(socket.closedWith?.code).toBe(4408)

    const again = await nextSocket(socket)
    expect(again.sent.map((s) => JSON.parse(s))).toEqual([{ ...pods, resync: true }])
    mux.close()
  })

  it('keeps a quiet socket whose frames come every beat, also each a write late, for ten minutes', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket, listener } = await opened(mux)
    socket.frame(beat)
    // the server's longest healthy gap: a beat, then a frame whose write took its whole 10 s
    for (let waited = 0; waited < 600_000; waited += BEAT_MS + 10_000) {
      vi.advanceTimersByTime(BEAT_MS + 10_000)
      socket.frame(beat)
    }
    expect(socket.closedWith).toBeNull()
    expect(StandInSocket.made).toHaveLength(1)
    expect(listener).not.toHaveBeenCalled()
    mux.close()
  })

  it.each([
    ['names no beat', alive],
    ['names a beat under 1 s', { ...alive, everyMs: 50 }],
    ['names a beat past 25 s', { ...alive, everyMs: 60_000 }],
    ['names a beat that is no number', { ...alive, everyMs: '10000' }],
  ])('waits QUIET_MS for a server whose ALIVE frame %s', async (_name, first) => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    socket.frame(first)
    vi.advanceTimersByTime(QUIET_MS - 1)
    expect(socket.closedWith).toBeNull()
    vi.advanceTimersByTime(1)
    expect(socket.closedWith?.code).toBe(4408)
    mux.close()
  })

  it('lets a socket go that is not open within OPEN_MS, before any frame of any server, and opens another', async () => {
    const mux = new WebSocketMultiplexer()
    const asked = mux.subscribe(pods, vi.fn())
    await flush()
    const stalled = StandInSocket.made[0]
    vi.advanceTimersByTime(OPEN_MS - 1)
    expect(stalled.closedWith).toBeNull()
    vi.advanceTimersByTime(1)
    expect(stalled.closedWith?.code).toBe(4408)
    // the watch stays: subscribe gives its unsubscribe, not an error
    expect(typeof (await asked)).toBe('function')

    // nothing followed the list while the stalled socket was not open, so the next says it missed that
    const next = await nextSocket(stalled)
    expect(next.sent.map((s) => JSON.parse(s))).toEqual([{ ...pods, resync: true }])
    next.frame(data)
    vi.advanceTimersByTime(10 * QUIET_MS)
    expect(next.closedWith).toBeNull()
    mux.close()
  })

  // useKubeWatchList and useWatchChanges call subscribe with void: a socket let go before its open leaves no rejection
  // for the page, and the list hears the socket close as from any other.
  it('leaves no unhandled rejection when it lets a socket go before its open, for a caller that does not wait', async () => {
    const seen: unknown[] = []
    const record = (reason: unknown) => seen.push(reason)
    process.on('unhandledRejection', record)
    try {
      const mux = new WebSocketMultiplexer()
      const closed = vi.fn()
      mux.onSocketClosed(closed)
      void mux.subscribe(pods, vi.fn())
      await flush()
      vi.advanceTimersByTime(OPEN_MS)
      expect(StandInSocket.made[0].closedWith?.code).toBe(4408)
      expect(closed).toHaveBeenCalledTimes(1)
      vi.useRealTimers()
      for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
      expect(seen).toEqual([])
      mux.close()
    } finally {
      process.off('unhandledRejection', record)
    }
  })

  it('waits no more for the open of a socket that opens in time', async () => {
    const mux = new WebSocketMultiplexer()
    const asked = mux.subscribe(pods, vi.fn())
    await flush()
    const socket = StandInSocket.made[0]
    vi.advanceTimersByTime(OPEN_MS - 1)
    socket.open()
    await asked
    vi.advanceTimersByTime(10 * QUIET_MS)
    expect(socket.closedWith).toBeNull()
    expect(StandInSocket.made).toHaveLength(1)
    mux.close()
  })

  it('waits no more once the multiplexer is closed', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    socket.frame(alive)
    mux.close()
    vi.advanceTimersByTime(10 * QUIET_MS)
    await flush()
    expect(StandInSocket.made).toHaveLength(1)
  })
})

describe('an open socket that says nothing, and a watch the server refused', () => {
  beforeEach(() => {
    StandInSocket.made = []
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const refusal = { type: 'ERROR', clusterId: 'default', path: '/api/v1/pods', query: 'watch=1', error: { message: 'pods is forbidden', reason: 'forbidden' } }

  it('says once that a socket with no frame within SILENT_OPEN_MS of its open is silent, and keeps it open', async () => {
    const mux = new WebSocketMultiplexer()
    const told = vi.fn()
    mux.onSilent(told)
    const { socket } = await opened(mux)
    vi.advanceTimersByTime(SILENT_OPEN_MS - 1)
    expect(mux.silent()).toBe(false)
    expect(told).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(mux.silent()).toBe(true)
    expect(told).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10 * QUIET_MS)
    expect(told).toHaveBeenCalledTimes(1)
    expect(socket.closedWith).toBeNull()
    mux.close()
  })

  it.each([
    ['ALIVE', alive],
    ['a list frame', data],
  ])('a socket whose first frame (%s) came is never silent, and a late first frame ends the silence', async (_name, first) => {
    const mux = new WebSocketMultiplexer()
    const told = vi.fn()
    mux.onSilent(told)
    const { socket } = await opened(mux)
    vi.advanceTimersByTime(SILENT_OPEN_MS - 1)
    socket.frame(first)
    vi.advanceTimersByTime(SILENT_OPEN_MS * 2)
    expect(mux.silent()).toBe(false)
    expect(told).not.toHaveBeenCalled()
    mux.close()

    const late = new WebSocketMultiplexer()
    const lateSocket = (await opened(late)).socket
    vi.advanceTimersByTime(SILENT_OPEN_MS)
    expect(late.silent()).toBe(true)
    lateSocket.frame(first)
    expect(late.silent()).toBe(false)
    late.close()
  })

  it('a socket not yet open is not silent, and one that closed is not: the next socket is waited for afresh', async () => {
    const mux = new WebSocketMultiplexer()
    const told = vi.fn()
    mux.onSilent(told)
    void mux.subscribe(pods, vi.fn())
    await flush()
    vi.advanceTimersByTime(SILENT_OPEN_MS * 2)
    expect(mux.silent()).toBe(false)
    const first = StandInSocket.made[0]
    first.open()
    await flush()
    vi.advanceTimersByTime(SILENT_OPEN_MS)
    expect(mux.silent()).toBe(true)
    first.serverCloses(1001)
    expect(mux.silent()).toBe(false)

    const second = await nextSocket(first)
    expect(mux.silent()).toBe(false)
    vi.advanceTimersByTime(SILENT_OPEN_MS)
    expect(mux.silent()).toBe(true)
    expect(told).toHaveBeenCalledTimes(2)
    second.frame(alive)
    expect(mux.silent()).toBe(false)
    mux.close()
    expect(mux.silent()).toBe(false)
  })

  it('a watch whose last frame on the socket was an ERROR is refused until another frame of it, or the socket closes', async () => {
    const mux = new WebSocketMultiplexer()
    const { socket } = await opened(mux)
    socket.frame(alive)
    expect(mux.refuses('default', '/api/v1/pods', 'watch=1')).toBe(false)
    socket.frame(refusal)
    expect(mux.refuses('default', '/api/v1/pods', 'watch=1')).toBe(true)
    expect(mux.answers('default', '/api/v1/pods', 'watch=1')).toBe(false)
    socket.frame({ type: 'RESYNC', clusterId: 'default', path: '/api/v1/pods', query: 'watch=1' })
    expect(mux.refuses('default', '/api/v1/pods', 'watch=1')).toBe(false)
    socket.frame(refusal)
    expect(mux.refuses('default', '/api/v1/pods', 'watch=1')).toBe(true)
    socket.serverCloses(1001)
    expect(mux.refuses('default', '/api/v1/pods', 'watch=1')).toBe(false)
    mux.close()
  })
})
