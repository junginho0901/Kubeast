import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// The last review of the log view (12-20): a pod that came back under its name, a read that broke, and the way to follow
// again once a followed log has ended.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, a?: { defaultValue?: string } & Record<string, unknown>) => (a?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(a?.[n] ?? '')) }),
}))
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'c1' }))

import PodLogView from './PodLogView'
import { Checkbox } from '@/components/ui/Checkbox'

class ES {
  static CLOSED = 2
  static opened: ES[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string; lastEventId: string }) => void) | null = null
  private l = new Map<string, ((e: { data?: string }) => void)[]>()
  constructor(public url: string) {
    ES.opened.push(this)
  }
  addEventListener(n: string, f: (e: { data?: string }) => void) {
    this.l.set(n, [...(this.l.get(n) ?? []), f])
  }
  close() {
    this.readyState = 2
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  line(data: string) {
    this.onmessage?.({ data, lastEventId: '' })
  }
  fire(n: string, data?: string) {
    for (const f of this.l.get(n) ?? []) f({ data })
  }
}
beforeEach(() => {
  ES.opened = []
  vi.stubGlobal('EventSource', ES)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const st = (n: number) => `2026-12-19T10:00:0${n}.000000000Z`
const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id)
const text = (x: unknown): string =>
  Array.isArray(x) ? x.map(text).join('') : x && typeof x === 'object' ? text((x as { props?: { children?: unknown } }).props?.children) : x === null || x === undefined || typeof x === 'boolean' ? '' : String(x)
const say = (tree: unknown, id: string) => byId(tree, id).map((e) => text(e.props.children))

const pod = { namespace: 'shop', pod: 'web-0', container: 'app', defaultMode: 'follow' as const }
const workload = { namespace: 'shop', workload: { kind: 'StatefulSet', name: 'db' }, container: 'app', defaultMode: 'follow' as const }

describe('Y-6: a pod that came back under its name', () => {
  it('is not said to have ended while its lines come, and is counted once', () => {
    const r = () => fakeRender(() => PodLogView(workload))
    r()
    const es = ES.opened[0]
    es.open()
    es.fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'db-0' }], total: 1, all: ['db-0'] }))
    es.line(`0 1 ${st(1)} old run`)
    es.fire('pod', JSON.stringify({ i: 0, state: 'ended', reason: '' }))
    expect(say(r(), 'log-pod-ended')).toHaveLength(1)
    es.fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'db-0' }, { i: 1, name: 'db-0' }], total: 1, all: ['db-0'] }))
    es.line(`1 1 ${st(2)} new run`)
    vi.advanceTimersByTime(250)
    expect(say(r(), 'log-pod-ended')).toEqual([])
  })
})

describe('Y-1: a log that stopped at a line over 1 MiB', () => {
  it('keeps what the stream said of why, and does not say the container stopped writing', () => {
    const r = () => fakeRender(() => PodLogView(pod))
    r()
    const es = ES.opened[0]
    es.open()
    es.line(`${st(1)} one`)
    es.fire('error', 'a line is longer than 1 MiB; the log stops there')
    es.fire('finish', '{"reason":"line_too_long"}')
    vi.advanceTimersByTime(250)
    const tree = r()
    expect(say(tree, 'pod-logs-error').join('')).toContain('longer than 1 MiB')
    expect(say(tree, 'log-ended')).toEqual([])
  })
})

describe('Y-7: a followed log that ended', () => {
  it('can be followed again from the view: the Follow button and a button of its own open a new stream', () => {
    const r = () => fakeRender(() => PodLogView(pod))
    r()
    ES.opened[0].open()
    ES.opened[0].fire('finish', '{"reason":"ended"}')
    vi.advanceTimersByTime(250)
    const tree = r()
    expect(say(tree, 'log-load')).toEqual(['Follow again'])
    ;(byId(tree, 'log-follow')[0].props.onClick as () => void)()
    r()
    expect(ES.opened, 'a second stream was opened').toHaveLength(2)
    expect(ES.opened[0].readyState).toBe(2)
    // a stream running has no such button
    ES.opened[1].open()
    expect(say(r(), 'log-load')).toEqual([])
  })

  it('does not say the log has no lines when the server would not follow it: nothing was read', () => {
    const r = () => fakeRender(() => PodLogView(pod))
    r()
    ES.opened[0].open()
    ES.opened[0].fire('stream-limit', 'followed_log_limit')
    vi.advanceTimersByTime(250)
    const tree = r()
    expect(say(tree, 'log-stopped').join('')).not.toBe('')
    expect(say(tree, 'pod-log-box').join('')).not.toContain('No logs available')
  })
})

const pods = (names: string[], total: number, looking: string[] | null = null) =>
  JSON.stringify({ pods: names.map((name, i) => ({ i, name })), total, all: [...new Set(names)], looking })

describe('what is told of a pod that ended', () => {
  const opened = () => {
    const r = () => fakeRender(() => PodLogView(workload))
    r()
    const es = ES.opened[0]
    es.open()
    return { r, es }
  }

  it('stays when another pod joins, though the pod ran before under an earlier number', () => {
    const { r, es } = opened()
    es.fire('pods', pods(['db-0'], 1))
    es.fire('pod', JSON.stringify({ i: 0, state: 'ended', reason: '' }))
    es.fire('pods', pods(['db-0', 'db-0'], 1))
    es.fire('pod', JSON.stringify({ i: 1, state: 'ended', reason: '' }))
    es.fire('pods', pods(['db-0', 'db-0', 'db-1'], 2))
    expect(say(r(), 'log-pod-ended')).toHaveLength(1)
    expect(say(r(), 'log-pods').join('')).toContain('Following 1 of 2 pods')
  })

  it('stays for one that ran again and found no place', () => {
    const { r, es } = opened()
    es.fire('pods', pods(['db-0'], 1))
    es.fire('pod', JSON.stringify({ i: 0, state: 'ended', reason: '' }))
    es.fire('pods', pods(['db-0', 'db-0'], 1))
    es.fire('pod', JSON.stringify({ i: 1, state: 'limit', reason: 'no place for one more followed log' }))
    es.fire('pods', pods(['db-0', 'db-0'], 1))
    expect(say(r(), 'log-pod-problem').join('')).toContain('no place for one more followed log')
  })

  it('says that its next run is looked for while it is, and the log can be followed again at once', () => {
    const { r, es } = opened()
    es.fire('pods', pods(['db-0'], 1))
    expect(say(r(), 'log-load')).toEqual([])
    es.fire('pod', JSON.stringify({ i: 0, state: 'ended', reason: '' }))
    es.fire('pods', pods(['db-0'], 1, ['db-0']))
    expect(say(r(), 'log-pod-ended')).toEqual(['Pod db-0 ended. Its next run is looked for, for up to 6 minutes.'])
    expect(say(r(), 'log-load')).toEqual(['Follow again'])
    es.fire('pods', pods(['db-0'], 1))
    expect(say(r(), 'log-pod-ended')).toEqual(['Pod db-0 ended: its log writes no more.'])
  })

  it('says why a log cannot be opened for now, still counts the pod, and takes it back once it opens', () => {
    const { r, es } = opened()
    es.fire('pods', pods(['db-0'], 1))
    es.fire('pod', JSON.stringify({ i: 0, state: 'retry', reason: 'the server is currently unable to handle the request' }))
    expect(say(r(), 'log-pod-retry').join('')).toContain('tried again, for up to 6 minutes: the server is currently unable')
    expect(say(r(), 'log-pods').join('')).not.toContain('Following 0')
    es.fire('pod', JSON.stringify({ i: 0, state: 'open', reason: '' }))
    expect(say(r(), 'log-pod-retry')).toEqual([])
  })
})

describe('the choice of pods', () => {
  it('counts a pod that ran ten times once, so another can be picked', () => {
    const r = () => fakeRender(() => PodLogView(workload))
    r()
    const es = ES.opened[0]
    es.open()
    es.fire('pods', JSON.stringify({ pods: Array.from({ length: 10 }, (_, i) => ({ i, name: 'db-0' })), total: 2, all: ['db-0', 'db-1'] }))
    const open = elementsOf(r(), (p) => typeof p.onClick === 'function' && text(p.children) === 'Choose pods')
    ;(open[0].props.onClick as () => void)()
    const boxes = elementsOf(r(), (p, type) => type === Checkbox && !p['data-testid'])
    expect(boxes.map((b) => [b.props.checked, b.props.disabled])).toEqual([[true, true], [false, false]])
  })
})
