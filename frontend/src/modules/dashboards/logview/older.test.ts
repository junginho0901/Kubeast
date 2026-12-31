import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))

import type { LogSearchLine } from '@/services/api/types'
import { queryApi } from '../api'
import { runRequest, type PanelRequest } from '../queries'
import { clearQuiet } from '../logWindows'
import { OLDER_MAX_LINES, mergeOlder, oldestMs, olderReader } from './older'

const line = (ts: string, text = 'x', pod = 'p'): LogSearchLine => ({ ts, line: text, namespace: 'ns', pod, container: 'c' })
const req = (over: Partial<Extract<PanelRequest, { kind: 'logs' }>> = {}): PanelRequest => ({
  kind: 'logs', refId: 'A', cluster: 'c1', expr: '{app="x"}', start: '2026-12-11T09:00:00.000Z', end: '2026-12-11T10:00:00.000Z', limit: 1000, ...over,
})

// a block body: a hook that returns a function has it run as its teardown, and mockReset returns the mock itself, so the
// mock was called after the test and its refusal was reported as an error of the test
beforeEach(() => {
  get.mockReset()
})

describe('reading older lines goes the way the first read goes', () => {
  it('asks the same route, query, start, door and cluster, with the end moved to the oldest line', async () => {
    get.mockResolvedValue({ data: { lines: [line('2026-12-11T09:30:00.000Z')], truncated: false } })
    const r = req({ dashboard: 'dash1', origin: 'dashboard', source: 'loki-b' })
    await queryApi.logql('c1', '{app="x"}', r.kind === 'logs' ? r.start : '', '2026-12-11T10:00:00.000Z', 1000, undefined, 'dash1', undefined, 'dashboard', 'loki-b', true)
    const first = get.mock.calls[0]
    get.mockClear()
    const older = olderReader([r])!
    await older(Date.parse('2026-12-11T09:45:00.000Z'))
    const second = get.mock.calls[0]
    expect(second[0]).toBe(first[0])
    expect(second[1].params).toEqual({ ...first[1].params, end: '2026-12-11T09:45:00.001Z' })
    expect(second[1].headers).toEqual(first[1].headers)
  })

  it('takes a namespace-limited panel\'s read through that namespace\'s route only, and never to the cluster-wide one', async () => {
    get.mockResolvedValue({ data: { lines: [], truncated: false } })
    await olderReader([req({ namespace: 'team-a' })])!(Date.parse('2026-12-11T09:45:00.000Z'))
    expect(get.mock.calls[0][0]).toBe('/cluster/namespaces/team-a/logsearch/query')
    expect(get.mock.calls[0][1].params.dashboard).toBeUndefined()
  })

  it('gives back exactly the lines the answer holds and what the store says of the cut', async () => {
    get.mockResolvedValue({ data: { lines: [line('2026-12-11T09:40:00.000Z'), line('2026-12-11T09:41:00.000Z')], truncated: true } })
    const page = await olderReader([req()])!(Date.parse('2026-12-11T09:45:00.000Z'))
    expect(page.lines.map((l) => l.ts)).toEqual(['2026-12-11T09:40:00.000Z', '2026-12-11T09:41:00.000Z'])
    expect(page.truncated).toBe(true)
  })

  it('passes an asynchronous refusal on and shows no line of its own', async () => {
    get.mockRejectedValue(Object.assign(new Error('forbidden'), { response: { status: 403 } }))
    let failure: unknown = null
    try {
      await olderReader([req()])!(1)
    } catch (e) {
      failure = e
    }
    expect((failure as Error | null)?.message).toBe('forbidden')
    expect((failure as { response?: { status?: number } }).response?.status).toBe(403)
  })

  it('passes a refusal thrown at the call on the same way', async () => {
    get.mockImplementation(() => { throw Object.assign(new Error('forbidden'), { response: { status: 403 } }) })
    let failure: unknown = null
    try {
      await olderReader([req()])!(1)
    } catch (e) {
      failure = e
    }
    expect((failure as Error | null)?.message).toBe('forbidden')
  })

  it('has no way to read for a panel without exactly one log read', () => {
    expect(olderReader([])).toBeUndefined()
    expect(olderReader([req(), req({ refId: 'B' })])).toBeUndefined()
    expect(olderReader([{ kind: 'skipped', refId: 'A', reason: 'empty' }])).toBeUndefined()
  })
})

describe('holding the older lines', () => {
  it('finds the oldest time and adds only lines not held', () => {
    const held = [line('2026-12-11T10:00:00Z', 'a'), line('2026-12-11T09:59:00Z', 'b')]
    expect(oldestMs(held)).toBe(Date.parse('2026-12-11T09:59:00Z'))
    expect(oldestMs([])).toBeUndefined()
    const m = mergeOlder(held, [line('2026-12-11T09:59:00Z', 'b'), line('2026-12-11T09:59:00Z', 'b2'), line('2026-12-11T09:58:00Z', 'c')])
    expect(m.added).toBe(2)
    expect(m.lines.map((l) => l.line)).toEqual(['a', 'b', 'b2', 'c'])
  })

  it('keeps no more than the cap', () => {
    const held = Array.from({ length: OLDER_MAX_LINES - 1 }, (_, i) => line(`2026-12-11T09:00:00.${String(i).padStart(3, '0')}Z`, `h${i}`))
    const m = mergeOlder(held, [line('2026-12-10T00:00:00Z', 'n1'), line('2026-12-10T00:00:01Z', 'n2')])
    expect(m.lines).toHaveLength(OLDER_MAX_LINES)
    expect(m.added).toBe(1)
  })
})

describe('the stream labels of an answer', () => {
  // two answers that name the same two streams in the opposite order
  const answer = (ts: string, order: string[]) => ({ data: { lines: order.map((app, i) => ({ ...line(ts, app), stream: i })), streams: order.map((app) => ({ app })), truncated: false } })
  const ownLabels = (lines: LogSearchLine[]) => lines.map((l) => [l.line, l.streamLabels?.app])

  it('stay with their line through the windows of one read', async () => {
    clearQuiet()
    get.mockResolvedValueOnce(answer('2026-12-11T09:50:00.000Z', ['a', 'b'])).mockResolvedValueOnce(answer('2026-12-11T08:00:00.000Z', ['b', 'a']))
    const out = await runRequest(req({ start: '2026-12-11T07:00:00.000Z', expr: '{app="windows"}' }))
    expect(get).toHaveBeenCalledTimes(2)
    expect(ownLabels(out.logs ?? [])).toEqual([['a', 'a'], ['b', 'b'], ['b', 'b'], ['a', 'a']])
  })

  it('are on the older lines too', async () => {
    get.mockResolvedValue(answer('2026-12-11T09:30:00.000Z', ['b', 'a']))
    const page = await olderReader([req()])!(Date.parse('2026-12-11T09:45:00.000Z'))
    expect(ownLabels(page.lines)).toEqual([['b', 'b'], ['a', 'a']])
  })
})
