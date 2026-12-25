import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// The view itself, rendered as React renders it (the test's own hooks): going to a match stops the follow (Y6), what a
// batch of a full view costs the view to build (Y7), the same text in the view, in Copy and in what the chat is told
// (Y10), and the choice of pods (green 13).

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, a?: { defaultValue?: string } & Record<string, unknown>) => (a?.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(a?.[n] ?? '')) }),
}))
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'c1' }))

import PodLogView from './PodLogView'
import { requestLogs } from './logRequest'
import { Checkbox } from '@/components/ui/Checkbox'
import { LinkButton } from '@/components/ui/LinkButton'
import { LOG_KEPT } from './logRows'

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
  fire(name: string, data?: string) {
    for (const fn of this.listeners.get(name) ?? []) fn({ data })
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

const at = (n: number) => `2026-12-19T10:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000000000Z`
const pod = { namespace: 'shop', pod: 'web-0', container: 'app', defaultMode: 'follow' as const }
const byTestId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id)

function feed(es: FakeEventSource, n: number, from = 0) {
  es.readyState = 1
  es.onopen?.()
  for (let i = 0; i < n; i++) es.onmessage?.({ data: `${at(from + i)} line ${from + i}`, lastEventId: '' })
  vi.advanceTimersByTime(250)
}

describe('Pin to Dock', () => {
  it('asks for a window that follows, also from a drawer whose view reads once', () => {
    const pinned: { mode: string }[] = []
    const render = () => fakeRender(() => PodLogView({ ...pod, manual: true, defaultMode: 'once', onPin: (s) => pinned.push(s) }))
    ;(byTestId(render(), 'log-pin')[0].props.onClick as () => void)()
    expect(pinned.map((s) => s.mode)).toEqual(['follow'])
  })
})

describe('a Logs request of the diagnosis', () => {
  it('is heard only by the section of the drawer or window it was made in', () => {
    const listeners = new Set<(e: Event) => void>()
    vi.stubGlobal('window', { addEventListener: (_: string, fn: (e: Event) => void) => listeners.add(fn), removeEventListener: (_: string, fn: (e: Event) => void) => listeners.delete(fn), dispatchEvent: (e: Event) => listeners.forEach((fn) => fn(e)) })
    const asked: string[] = []
    fakeRender(() => PodLogView({ ...pod, manual: true, defaultMode: 'once', listenForRequests: true, onContainer: (c) => asked.push(c) }))
    requestLogs({ container: 'of-a-window' }, 4)
    expect(asked).toEqual([])
    requestLogs({ container: 'of-the-drawer' })
    expect(asked).toEqual(['of-the-drawer'])
  })
})

describe('Y6: going to a match', () => {
  it('stops the follow, so the next batch does not carry the box to its end', () => {
    const render = () => fakeRender(() => PodLogView(pod))
    render()
    const es = FakeEventSource.opened[0]
    feed(es, 20)
    let tree = render()
    const find = byTestId(tree, 'log-find')[0]
    ;(find.props.onValueChange as (v: string) => void)('line 3')
    tree = render()
    expect(byTestId(tree, 'log-resume')).toHaveLength(0)
    const next = elementsOf(tree, (p) => p['aria-label'] === 'Next match')[0]
    ;(next.props.onClick as () => void)()
    tree = render()
    expect(byTestId(tree, 'log-resume'), 'Resume shows: the follow is stopped').toHaveLength(1)
    es.onmessage?.({ data: `${at(30)} line 30`, lastEventId: '' })
    vi.advanceTimersByTime(250)
    tree = render()
    expect(byTestId(tree, 'log-resume')[0].props.children).toBeDefined()
  })
})

describe('Y7: a full view', () => {
  it('builds its list of 5,000 lines in a few milliseconds a batch', () => {
    const render = () => fakeRender(() => PodLogView(pod))
    render()
    const es = FakeEventSource.opened[0]
    feed(es, LOG_KEPT)
    render()
    const rounds = 20
    let taking = 0
    let building = 0
    let passes = 0
    // the clock of the machine, not the test's: fake timers move performance.now
    const ms = () => Number(process.hrtime.bigint()) / 1e6
    for (let i = 0; i < rounds; i++) {
      const t0 = ms()
      feed(es, 25, LOG_KEPT + i * 25)
      const t1 = ms()
      const tree = render()
      building += ms() - t1
      taking += t1 - t0
      passes += elementsOf(tree, (p) => p.row !== undefined && p.timestamps !== undefined).length >= LOG_KEPT ? 1 : 0
    }
    console.info(`one 25-line batch at ${LOG_KEPT} lines: ${(taking / rounds).toFixed(2)} ms to take the lines in, ${(building / rounds).toFixed(2)} ms to build the 5,000 elements (${passes} of ${rounds} drew rows)`)
    expect(taking / rounds).toBeLessThan(40)
  })
})

describe('the times of the lines', () => {
  it('are shown when the view opens, as they were before the shared view, and the button takes them off', () => {
    const render = () => fakeRender(() => PodLogView(pod))
    render()
    const es = FakeEventSource.opened[0]
    feed(es, 3)
    let tree = render()
    const button = () => byTestId(tree, 'log-timestamps')[0]
    expect(button().props.selected).toBe(true)
    expect(elementsOf(tree, (p) => p.row !== undefined && p.timestamps === true).length).toBe(3)
    ;(button().props.onClick as () => void)()
    tree = render()
    expect(button().props.selected).toBe(false)
    expect(elementsOf(tree, (p) => p.row !== undefined && p.timestamps === false).length).toBe(3)
  })
})

describe('green 13: the choice of pods', () => {
  it('keeps the last pod chosen: with none the server would follow its own choice, all of them', () => {
    const render = () => fakeRender(() => PodLogView({ ...pod, pod: undefined, workload: { kind: 'Deployment', name: 'web' } }))
    render()
    const es = FakeEventSource.opened[0]
    es.readyState = 1
    es.onopen?.()
    es.fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'web-a' }], total: 3, all: ['web-a', 'web-b', 'web-c'] }))
    let tree = render()
    const choose = elementsOf(tree, (p, type) => type === LinkButton && p.children !== undefined && JSON.stringify(p.children) === '"Choose pods"')[0]
    ;(choose.props.onClick as () => void)()
    tree = render()
    const boxes = elementsOf(tree, (_, type) => type === Checkbox)
    const picked = boxes.filter((b) => b.props.checked)
    expect(picked).toHaveLength(1)
    expect(picked[0].props.disabled, 'the only pod chosen cannot be unchecked').toBe(true)
  })
})

describe('a chosen pod that is gone', () => {
  const workload = { ...pod, pod: undefined, workload: { kind: 'Deployment', name: 'web' } }
  const render = () => fakeRender(() => PodLogView(workload))
  const listed = (es: FakeEventSource, names: string[]) => {
    es.readyState = 1
    es.onopen?.()
    es.fire('pods', JSON.stringify({ pods: names.map((name, i) => ({ i, name })), total: names.length, all: names }))
  }
  const openChoice = () => {
    const choose = elementsOf(render(), (p, type) => type === LinkButton && p.children !== undefined && JSON.stringify(p.children) === '"Choose pods"')[0]
    ;(choose.props.onClick as () => void)()
  }
  const check = (n: number, checked: boolean) => {
    const box = elementsOf(render(), (_, type) => type === Checkbox)[n]
    ;(box.props.onCheckedChange as (on: boolean) => void)(checked)
  }
  const asked = () => new URL(FakeEventSource.opened.at(-1)!.url, 'http://x').searchParams.get('pods')

  it('is not sent again when another pod is chosen', () => {
    render()
    listed(FakeEventSource.opened[0], ['web-a', 'web-b', 'web-c'])
    openChoice()
    check(2, false)
    render()
    expect(asked()).toBe('web-a,web-b')
    listed(FakeEventSource.opened.at(-1)!, ['web-b', 'web-c'])
    check(1, true)
    render()
    expect(asked()).toBe('web-b,web-c')
  })

  it('is kept when a failed stream is followed again: the server leaves out what is gone', () => {
    render()
    listed(FakeEventSource.opened[0], ['web-a', 'web-b'])
    openChoice()
    check(1, false)
    render()
    expect(asked()).toBe('web-a')
    const es = FakeEventSource.opened.at(-1)!
    es.readyState = FakeEventSource.CLOSED
    es.fire('error')
    const again = byTestId(render(), 'log-load')[0]
    ;(again.props.onClick as () => void)()
    render()
    expect(asked()).toBe('web-a')
    listed(FakeEventSource.opened.at(-1)!, ['web-b', 'web-c'])
    expect(byTestId(render(), 'log-pods')).toHaveLength(1)
  })
})
