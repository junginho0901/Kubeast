import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// A Dock log window that is taken off the screen and drawn again: what it reads, how far back, and that no line is lost
// or shown twice. The window's keep is the test's own; EventSource too.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
// the cluster on screen is never the window's here
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'on-screen' }))

import { api } from '@/services/api'
import { formatTime } from '@/utils/time'
import { newKeep, resumeSeconds, resumeTail, type LogKeep, type LogSettings } from './logKeep'
import { LineDedup } from './logRows'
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
  /** The connection is lost: the browser will open it again. */
  drop() {
    this.fire('error')
  }
  fire(name: string, data?: string) {
    for (const fn of this.listeners.get(name) ?? []) fn({ data })
  }
}

beforeEach(() => {
  FakeEventSource.opened = []
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-19T11:00:00Z'))
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const settings: LogSettings = { mode: 'follow', previous: false, lines: 100, since: 0, level: 'all', find: '', stamps: true, wrap: true, json: false, chosen: [], again: 0 }
const base: LogViewInput = { namespace: 'shop', pod: 'web-0', container: 'app', mode: 'follow', previous: false, tailLines: 100, sinceSeconds: 0, enabled: true, again: 0, tr: (_k, fb) => fb, clusterId: 'c1' }
const stamp = (s: number, zone = 'Z') => `2026-12-19T10:00:${String(s).padStart(2, '0')}.000000000${zone}`
const last = () => FakeEventSource.opened.at(-1)!
const query = () => new URL(last().url, 'http://x').searchParams

// draws the view, and takes it off the screen again as the Dock does
const draw = (keep: LogKeep, input: Partial<LogViewInput> = {}) => {
  const render = () => fakeRender(() => useLogView({ ...base, keep, ...input }))
  render()
  return render
}
const texts = (keep: LogKeep) => keep.store.rows.filter((r) => r.pod >= 0).map((r) => r.text)
/** A window that followed two lines, was open for `open` ms and then taken off the screen. */
function left(open = 60_000, input: Partial<LogViewInput> = {}): LogKeep {
  const keep = newKeep(settings)
  draw(keep, input)
  last().open()
  vi.advanceTimersByTime(open)
  last().line(`${stamp(10)} ten`)
  last().line(`${stamp(12)} twelve`)
  fakeUnmount()
  return keep
}

describe('a log window drawn again', () => {
  it('reads its own cluster, not the one on screen', () => {
    left()
    expect(query().get('cluster')).toBe('c1')
  })

  it('keeps the lines still waiting for their batch and those held apart while paused, and opens nothing while away', () => {
    const keep = newKeep(settings)
    const render = draw(keep)
    last().open()
    last().line(`${stamp(1)} one`)
    vi.advanceTimersByTime(250)
    render().pause()
    last().line(`${stamp(2)} held apart`)
    vi.advanceTimersByTime(250)
    last().line(`${stamp(3)} not yet shown`)
    fakeUnmount()
    expect(last().readyState).toBe(FakeEventSource.CLOSED)
    expect(texts(keep)).toEqual(['one', 'held apart', 'not yet shown'])
    vi.advanceTimersByTime(3_600_000)
    expect(FakeEventSource.opened).toHaveLength(1)
  })

  it('follows again from when its last line came, by the browser clock, and says so before the new lines', () => {
    const keep = left()
    vi.advanceTimersByTime(600_000)
    const render = draw(keep, { sinceSeconds: 0 })
    expect(query().get('since_seconds')).toBe('630')
    expect(query().get('tail_lines')).toBe('5000')
    expect(render().store.rows.map((r) => r.text)).toEqual(['ten', 'twelve'])
    last().open()
    last().line(`${stamp(12)} twelve`)
    last().line(`${stamp(13)} thirteen`)
    vi.advanceTimersByTime(250)
    const rows = render().store.rows
    expect(rows.map((r) => r.pod < 0)).toEqual([false, false, true, false])
    expect(texts(keep)).toEqual(['ten', 'twelve', 'thirteen'])
  })

  it('is not held to the period chosen: what was missed is read, however short the period', () => {
    const keep = left(60_000, { sinceSeconds: 300 })
    vi.advanceTimersByTime(600_000)
    draw(keep, { sinceSeconds: 300 })
    expect(query().get('since_seconds')).toBe('630')
  })

  it('reads from the start after a connection closed within 5 seconds, or after anything it reads changed', () => {
    const early = left(1000)
    draw(early)
    expect(query().get('since_seconds')).toBeNull()
    expect(early.store.rows).toHaveLength(0)
    fakeUnmount()
    for (const change of [{ container: 'sidecar' }, { tailLines: 500 }]) {
      const keep = left()
      draw(keep, change)
      expect(query().get('since_seconds'), JSON.stringify(change)).toBeNull()
      expect(keep.store.rows).toHaveLength(0)
      fakeUnmount()
    }
  })

  it('keeps its lines on Follow again, and says nothing of a window that was minimized', () => {
    const keep = left()
    const render = draw(keep, { again: 1 })
    expect(query().get('since_seconds')).toBe('30')
    last().open()
    last().line(`${stamp(13)} thirteen`)
    vi.advanceTimersByTime(250)
    expect(render().store.rows.map((r) => r.text)).toEqual(['ten', 'twelve', 'thirteen'])
  })

  it('goes back to the last settled connection when the one that read again is closed within 5 seconds', () => {
    const keep = left()
    vi.advanceTimersByTime(600_000)
    draw(keep)
    last().open()
    last().line(`${stamp(12)} twelve`)
    vi.advanceTimersByTime(1000)
    fakeUnmount()
    vi.advanceTimersByTime(60_000)
    draw(keep)
    expect(query().get('since_seconds')).toBe('691')
    expect(texts(keep)).toEqual(['ten', 'twelve'])
  })

  it('counts from before the cut when closed while a dropped connection is still catching up', () => {
    const keep = newKeep(settings)
    draw(keep)
    last().open()
    vi.advanceTimersByTime(60_000)
    last().line(`${stamp(10)} ten`)
    last().drop()
    vi.advanceTimersByTime(600_000)
    last().open()
    last().line(`${stamp(12)} twelve`)
    vi.advanceTimersByTime(1000)
    fakeUnmount()
    draw(keep)
    expect(query().get('since_seconds')).toBe('631')
  })

  it('asks once more with the range worked out again when the connection opens long after it was asked for', () => {
    const keep = left()
    const render = draw(keep)
    expect(query().get('since_seconds')).toBe('30')
    const late = last()
    vi.advanceTimersByTime(25_000)
    late.open()
    render()
    expect(late.readyState).toBe(FakeEventSource.CLOSED)
    expect(FakeEventSource.opened).toHaveLength(3)
    expect(query().get('since_seconds')).toBe('55')
    vi.advanceTimersByTime(25_000)
    last().open()
    render()
    expect(FakeEventSource.opened).toHaveLength(3)
  })

  it('does not call a cut of a shown window being minimized when it then asks once more', () => {
    const keep = left()
    const hidden = Date.now()
    vi.advanceTimersByTime(600_000)
    const render = draw(keep, { tr: (_k, fb, o) => fb.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(o?.[name])) })
    const first = last()
    const shown = Date.now()
    first.open()
    vi.advanceTimersByTime(25_000)
    first.drop()
    vi.advanceTimersByTime(3_000)
    first.open()
    render()
    expect(last()).not.toBe(first)
    last().open()
    last().line(`${stamp(13)} thirteen`)
    vi.advanceTimersByTime(250)
    const notes = render().store.rows.filter((r) => r.pod < 0).map((r) => r.text)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(formatTime(hidden))
    expect(notes[0]).toContain(formatTime(shown))
  })

  // the address still holds the range of the first try: opened again a minute on it would start that much later
  it('works the range out again when a read that failed is opened again with no line had', () => {
    const keep = left()
    vi.advanceTimersByTime(600_000)
    const render = draw(keep)
    last().open()
    last().fire('error', 'kubelet')
    last().drop()
    vi.advanceTimersByTime(60_000)
    last().open()
    render()
    expect(FakeEventSource.opened).toHaveLength(3)
    expect(query().get('since_seconds')).toBe('690')
  })

  it('keeps the lines when Follow again drops the chosen pods, and starts over when other pods are chosen', () => {
    const workload = { pod: undefined, workload: { kind: 'Deployment', name: 'web' } }
    const keep = newKeep(settings)
    draw(keep, { ...workload, pods: ['web-0'] })
    last().open()
    last().fire('pods', JSON.stringify({ pods: [{ i: 0, name: 'web-0' }], total: 1 }))
    vi.advanceTimersByTime(60_000)
    last().line(`0 1 ${stamp(1)} from web-0`)
    fakeUnmount()
    draw(keep, { ...workload, pods: [], again: 1 })
    expect(query().get('since_seconds')).toBe('30')
    expect(texts(keep)).toEqual(['from web-0'])
    fakeUnmount()
    draw(keep, { ...workload, pods: ['web-1'], again: 1 })
    expect(query().get('since_seconds')).toBeNull()
    expect(keep.store.rows).toHaveLength(0)
  })

  it('keeps the lines on Follow again right after a log that ended within 5 seconds', () => {
    const keep = newKeep(settings)
    draw(keep)
    last().open()
    last().line(`${stamp(10)} ten`)
    vi.advanceTimersByTime(1000)
    last().fire('finish', '{"reason":"ended"}')
    fakeUnmount()
    draw(keep, { again: 1 })
    expect(query().get('since_seconds')).toBe('31')
    expect(texts(keep)).toEqual(['ten'])
  })

  it('keeps the lines when a first connection cut early is refused on reconnect, then followed again', () => {
    const keep = newKeep(settings)
    draw(keep)
    last().open()
    last().line(`${stamp(10)} ten`)
    vi.advanceTimersByTime(1000)
    last().drop()
    last().open()
    last().fire('finish', '{"reason":"not_read"}')
    fakeUnmount()
    draw(keep, { again: 1 })
    expect(texts(keep)).toEqual(['ten'])
  })

  it('puts no note of its own when nothing new came while the window was away', () => {
    const keep = left()
    for (let i = 0; i < 2; i++) {
      draw(keep)
      last().open()
      vi.advanceTimersByTime(6000)
      last().line(`${stamp(12)} twelve`)
      vi.advanceTimersByTime(250)
      fakeUnmount()
    }
    expect(keep.store.rows.map((r) => r.text)).toEqual(['ten', 'twelve'])
  })

  it('says nothing of the log ending when it could not be read, and keeps the reason and the lines', () => {
    const keep = left()
    const render = draw(keep)
    last().open()
    last().fire('error', 'pods "web-0" not found')
    last().fire('finish', '{"reason":"not_read"}')
    const view = render()
    expect([view.phase, view.note, view.reason]).toEqual(['ended', null, 'pods "web-0" not found'])
    expect(texts(keep)).toEqual(['ten', 'twelve'])
  })

  it('shows a one-time log again with no request, and reads again on Refresh', async () => {
    const read = vi.spyOn(api, 'getPodLogs').mockResolvedValue(`${stamp(1)} before restart\n`)
    const keep = newKeep({ ...settings, mode: 'once', previous: true })
    draw(keep, { mode: 'once', previous: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenLastCalledWith('shop', 'web-0', 'app', 100, true, { sinceSeconds: undefined, timestamps: true, cluster: 'c1' })
    fakeUnmount()
    const render = draw(keep, { mode: 'once', previous: true })
    expect(read).toHaveBeenCalledTimes(1)
    expect(render().phase).toBe('ended')
    expect(texts(keep)).toEqual(['before restart'])
    fakeUnmount()
    draw(keep, { mode: 'once', previous: true, again: 1 })
    expect(read).toHaveBeenCalledTimes(2)
    expect(FakeEventSource.opened).toHaveLength(0)
  })

  it('shares what it keeps between the pods of a workload, and keeps their lines when the chosen pods are gone', () => {
    const workload = { pod: undefined, workload: { kind: 'Deployment', name: 'web' } }
    const keep = newKeep(settings)
    draw(keep, workload)
    last().open()
    last().fire('pods', JSON.stringify({ pods: Array.from({ length: 10 }, (_, i) => ({ i, name: `web-${i}` })), total: 10 }))
    vi.advanceTimersByTime(60_000)
    last().line(`0 1 ${stamp(1)} from web-0`)
    fakeUnmount()
    const render = draw(keep, workload)
    expect(query().get('tail_lines')).toBe('500')
    last().open()
    last().fire('refused', JSON.stringify({ status: 404, reason: 'none of the chosen pods is one of this workload\'s pods any more' }))
    const view = render()
    expect(view.phase).toBe('refused')
    expect(view.reason).toContain('none of the chosen pods')
    expect(texts(keep)).toEqual(['from web-0'])
  })
})

describe('the range and the size of the read again', () => {
  const keep = (at: Partial<LogKeep>): LogKeep => ({ ...newKeep(settings), openedAt: 0, lastLineAt: 100_000, closedAt: 200_000, ...at })

  it('counts from the last line, not from the close that came long after it', () => {
    expect(resumeSeconds(keep({ closedAt: 700_000 }), 700_000)).toBe(630)
  })

  it('starts over with no line, a clock set back, or past what the server reads', () => {
    expect(resumeSeconds(keep({ lastLineAt: null }), 200_000)).toBeNull()
    expect(resumeSeconds(keep({}), 99_999)).toBeNull()
    expect(resumeSeconds(keep({}), 100_000 + 604_800_000)).toBeNull()
  })

  it('divides what the view keeps among the pods, never under the lines chosen', () => {
    expect(resumeTail(false, 100, 0)).toBe(5000)
    expect(resumeTail(true, 100, 10)).toBe(500)
    expect(resumeTail(true, 1000, 10)).toBe(1000)
    expect(resumeTail(true, 100, 0)).toBe(5000)
  })
})

describe('the lines read again', () => {
  const had = (lines: [string, string][]) => {
    const dedup = new LineDedup()
    for (const [at, text] of lines) dedup.accept('web-0', at, text)
    dedup.resumed()
    return (at: string, text: string) => dedup.accept('web-0', at, text)
  }

  it('drops those older than the first it remembers, however many there are', () => {
    const at = (n: number) => `2026-12-19T10:00:00.${String(n).padStart(9, '0')}Z`
    const again = had(Array.from({ length: 2500 }, (_, i): [string, string] => [at(i + 100), `line ${i}`]))
    // never remembered and older than all that are: shown before the window was opened
    expect(again(at(1), 'before the window')).toBe(false)
    expect(Array.from({ length: 2500 }, (_, i) => again(at(i + 100), `line ${i}`)).filter(Boolean)).toHaveLength(0)
    expect(again(at(9000), 'new')).toBe(true)
  })

  // fewer than are remembered, so nothing was forgotten and only the first remembered line says what is old
  it('drops a line older than all it holds when none was forgotten', () => {
    const again = had([[stamp(10), 'a']])
    expect(again(stamp(5), 'before the window')).toBe(false)
  })

  it('keeps a line it never saw that is older than the newest (stderr beside stdout)', () => {
    const again = had([[stamp(10), 'out'], [stamp(12), 'out later']])
    expect(again(stamp(11), 'err')).toBe(true)
    expect(again(stamp(12), 'out later')).toBe(false)
  })

  it('keeps the second and third of three alike when one had come', () => {
    const again = had([[stamp(1), 'x']])
    expect([again(stamp(1), 'x'), again(stamp(1), 'x'), again(stamp(1), 'x')]).toEqual([false, true, true])
  })

  it('keeps the lines of a pod of the same name on a node of another time zone', () => {
    const again = had([[stamp(30, '+09:00'), 'old node']])
    expect(again(stamp(1), 'new node')).toBe(true)
    expect(again(stamp(2), 'new node goes on')).toBe(true)
  })
})
