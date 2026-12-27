// A list read while the socket is not open yet misses what is deleted before a socket opens. The real followList,
// watchMultiplexer and app query client over a server that does what followWatch does: RESYNC once the watch is on when
// asked, then ADDED for what there is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryObserver } from '@tanstack/react-query'
import { followList, LIST_GATHER_MS } from '@/services/useKubeWatchList'
import { watchMultiplexer } from '@/services/watchMultiplexer'
import { appQueryClient } from '@/services/refusedDown'

const PATH = '/apis/apps/v1/deployments'
const KEY = ['workloads', 'deployments', 'all']
const cluster = new Set<string>()
const sockets: FakeSocket[] = []
const requests: { type: string; resync?: boolean }[] = []
let failOpens = 0

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  beat: ReturnType<typeof setInterval> | undefined
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e?: unknown) => void) | null = null
  heard = new Map<string, Set<() => void>>()
  constructor(public url: string) {
    sockets.push(this)
    const fails = failOpens > 0
    if (fails) failOpens -= 1
    setTimeout(() => {
      if (fails) return this.end()
      this.readyState = 1
      this.fire('open')
      this.say({ type: 'ALIVE', everyMs: 10_000 })
      this.beat = setInterval(() => this.say({ type: 'ALIVE', everyMs: 10_000 }), 10_000)
    }, 20)
  }
  fire(name: string) {
    ;[...(this.heard.get(name) ?? [])].forEach((fn) => fn())
  }
  addEventListener(name: string, fn: () => void) {
    this.heard.set(name, (this.heard.get(name) ?? new Set()).add(fn))
  }
  removeEventListener(name: string, fn: () => void) {
    this.heard.get(name)?.delete(fn)
  }
  say(m: object) {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) })
  }
  frame(type: string, extra: object = {}) {
    this.say({ type, clusterId: 'default', path: PATH, query: 'watch=1', ...extra })
  }
  send(text: string) {
    const m = JSON.parse(text)
    requests.push(m)
    if (m.type !== 'REQUEST') return
    setTimeout(() => {
      if (m.resync) this.frame('RESYNC')
      for (const name of cluster) this.frame('DATA', { data: { type: 'ADDED', object: { name, namespace: 'demo' } } })
    }, 30)
  }
  end() {
    clearInterval(this.beat)
    this.readyState = 3
    this.fire('close')
    this.onclose?.({ code: 1006 })
  }
  close() {
    this.end()
  }
}

let stops: (() => void)[] = []
let reads = 0

function openPage() {
  const client = appQueryClient()
  const observer = new QueryObserver(client, {
    queryKey: KEY,
    queryFn: async () => {
      reads += 1
      return [...cluster].map((name) => ({ name, namespace: 'demo' }))
    },
  })
  stops.push(observer.subscribe(() => {}))
  stops.push(followList(client, { clusterId: 'default', paths: [PATH], query: 'watch=1', queryKey: KEY, gatherEveryMs: LIST_GATHER_MS }))
  return () => (client.getQueryData(KEY) as { name: string }[] | undefined)?.map((r) => r.name)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('window', { location: { protocol: 'http:', host: 'test.local' }, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} })
  cluster.clear()
  cluster.add('api').add('old')
  sockets.length = 0
  requests.length = 0
  stops = []
  reads = 0
  failOpens = 0
})
afterEach(() => {
  stops.forEach((s) => s())
  watchMultiplexer.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a list whose first sockets do not open', () => {
  it('loses the row deleted while they retry, with one read more once a socket opens', async () => {
    failOpens = 2
    const names = openPage()
    await vi.advanceTimersByTimeAsync(500)
    expect(names()).toEqual(['api', 'old'])
    expect(reads).toBe(1)
    cluster.delete('old')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(names()).toEqual(['api'])
    expect(reads).toBe(2)
    expect(requests).toEqual([expect.objectContaining({ type: 'REQUEST', resync: true })])
  })

  it('is not read again and again while no socket ever opens', async () => {
    failOpens = Infinity
    openPage()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(sockets.length).toBeGreaterThan(10)
    expect(requests).toEqual([])
    expect(reads).toBe(1)
  })
})
