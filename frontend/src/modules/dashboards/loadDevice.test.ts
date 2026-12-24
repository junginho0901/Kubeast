import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { clearHeldReads } from './incremental'
import { clearQuiet, logWindows, LOG_WINDOW_MIN_RANGE_MS } from './logWindows'
import { panelRequests, requestKey, runRequest, traceKey, type PanelContext, type PanelRequest } from './queries'
import { HEAVY_MS, HEAVY_POINTS, heavyOf, queryCostText, type ReadCost } from './readCost'
import { duplicateQueries, shareDuplicate, withSharedQueries } from './sharedQuery'
import { gateOf } from './bigPicture'
import SizeGate from './SizeGate'
import { panelReadOf, type Kept, type ReadSnapshot } from './usePanelResult'
import { completionSource } from './explore/source'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'

// S5, the load device: the cache key's store slot, the refresh that asks only the end, the read that leaves with the
// screen, the origin a read says, the heavy query mark, the log windows, the shared query and the size gate.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const adapter = client.defaults.adapter
beforeEach(() => {
  clearHeldReads()
  clearQuiet()
})
afterEach(() => {
  client.defaults.adapter = adapter
})

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const HOUR = 3_600_000
const ctx = (shift = 0, over: Partial<PanelContext> = {}): PanelContext => ({
  cluster: 'kind-a', fromMs: FROM + shift, toMs: FROM + HOUR + shift, widthPx: 600, scope: { variables: [], fromMs: FROM + shift, toMs: FROM + HOUR + shift }, utcOffsetSec: 0, ...over,
})
const cpu: Panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))' }] }

interface Sent {
  url: string
  params: Record<string, unknown>
  headers: Record<string, unknown>
  signal?: AbortSignal
}
function answering(answer: (s: Sent) => unknown): Sent[] {
  const sent: Sent[] = []
  client.defaults.adapter = async (config) => {
    const s: Sent = { url: String(config.url), params: { ...(config.params as Record<string, unknown>) }, headers: { ...(config.headers as unknown as Record<string, unknown>) }, signal: config.signal as AbortSignal | undefined }
    sent.push(s)
    return { data: answer(s), status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}
const rangeAnswer = (s: Sent) => {
  const start = Number(s.params.start)
  const end = Number(s.params.end)
  const step = Number(s.params.step)
  return { available: true, results: [{ metric: { pod: 'a' }, points: Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, i) => ({ t: start + i * step, v: i })) }] }
}

describe('the store slot of every cache key', () => {
  const requests = (over: Partial<PanelRequest> = {}): PanelRequest[] => {
    const base = (panel: Panel) => panelRequests(panel, ctx(0, { dashboard: 'd-1', logStore: 'loki', traceStore: 'tempo' }))[0]
    const panels: Panel[] = [
      cpu,
      { kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="web"}' }] },
      { kind: 'timeseries', queries: [{ refId: 'A', store: 'loki', expr: 'sum(rate({app="web"}[1m]))' }] },
      { kind: 'table', queries: [{ refId: 'A', store: 'tempo', expr: '{ status = error }' }] },
      { kind: 'timeseries', queries: [{ refId: 'A', store: 'tempo', expr: '{ } | rate()' }] },
      { kind: 'traces', queries: [{ refId: 'A', store: 'tempo', expr: '0123456789abcdef0123456789abcdef' }] },
    ]
    return panels.map((p) => ({ ...base(p), ...over }) as PanelRequest)
  }

  it('is the default store when the source is unset or empty, in every kind of read', () => {
    const plain = requests()
    expect(plain.map((r) => r.kind)).toEqual(['prometheus', 'logs', 'logMetric', 'traceSearch', 'traceMetric', 'trace'])
    expect(requests({ source: '' } as Partial<PanelRequest>).map(requestKey)).toEqual(plain.map(requestKey))
  })

  it('gives a Prometheus read held to namespaces a key of its own, and leaves an unheld read key as it was', () => {
    const [plain] = requests()
    const a = requestKey({ ...plain, namespaces: ['a'] } as PanelRequest)
    expect(a).not.toEqual(requestKey(plain))
    expect(a).not.toEqual(requestKey({ ...plain, namespaces: ['b'] } as PanelRequest))
    expect(requestKey({ ...plain, namespaces: [] } as PanelRequest)).toEqual(requestKey(plain))
  })

  it('gives a named store a key of its own in every kind of read,so one store never gets the answer of another', () => {
    const plain = requests()
    const named = requests({ source: 'jaeger-demo' } as Partial<PanelRequest>)
    plain.forEach((r, i) => {
      expect(requestKey(named[i]), r.kind).not.toEqual(requestKey(r))
      expect(requestKey(named[i]).flat(), r.kind).toContain('jaeger-demo')
    })
    expect(requestKey(requests({ source: 'a' } as Partial<PanelRequest>)[5])).not.toEqual(requestKey(requests({ source: 'b' } as Partial<PanelRequest>)[5]))
    expect(traceKey('c1', 'ABC', 'd', 'a')).not.toEqual(traceKey('c1', 'abc', 'd'))
    expect(traceKey('c1', 'ABC', 'd', '')).toEqual(traceKey('c1', 'abc', 'd'))
  })

  it("is in Explore's name and label reads too", async () => {
    const keys: unknown[][] = []
    const read = async <T,>(key: unknown[], _read: () => Promise<T>): Promise<T> => {
      keys.push(key)
      return { available: true, values: [], names: [], metrics: [] } as unknown as T
    }
    for (const source of ['', 'vl-b']) {
      const s = completionSource({ store: 'loki', cluster: 'c1', source, fromMs: FROM, toMs: FROM + HOUR, read })
      await s.suggest({ kind: 'labelName', prefix: '', store: 'loki' } as never)
    }
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toEqual(keys[1])
    expect(keys[1]).toContain('vl-b')
  })
})

describe('a refresh that asks only the end of the range', () => {
  it('sends the store the end of the range on the second read, and draws the whole range', async () => {
    const sent = answering(rangeAnswer)
    const first = await runRequest(panelRequests(cpu, ctx())[0])
    expect(Number(sent[0].params.start)).toBe(FROM / 1000)
    const later = panelRequests(cpu, ctx(60_000))[0]
    const second = await runRequest(later)
    expect(sent).toHaveLength(2)
    expect(Number(sent[1].params.start)).toBeGreaterThan(Number(sent[0].params.start))
    expect(Number(sent[1].params.end)).toBe(later.kind === 'prometheus' ? later.end : -1)
    const times = second.frames[0].times
    expect(times[0]).toBe(later.kind === 'prometheus' ? later.start : -1)
    expect(times.at(-1)).toBe(later.kind === 'prometheus' ? later.end : -1)
    expect(second.frames[0].times.length).toBe(first.frames[0].times.length)
    expect(second.cost?.askedPoints).toBeLessThan((second.cost?.wholePoints ?? 0) / 4)
  })

  it('reads a range of another cluster whole', async () => {
    const sent = answering(rangeAnswer)
    await runRequest(panelRequests(cpu, ctx())[0])
    await runRequest(panelRequests(cpu, ctx(60_000, { cluster: 'kind-b' }))[0])
    expect(Number(sent[1].params.start)).toBe(Number(sent[0].params.start) + 60)
  })

  it('leaves no refresh flicker: the panel keeps the drawing while the next read is on its way, and draws the merged one at once', async () => {
    answering(rangeAnswer)
    const done = await runRequest(panelRequests(cpu, ctx())[0])
    const answered = (data: typeof done, at: number): ReadSnapshot => ({ skipped: false, pending: false, failed: false, data, dataUpdatedAt: at, errorUpdatedAt: 0 })
    const first = panelReadOf(null, [answered(done, 1)], 'view')
    const pending: ReadSnapshot = { skipped: false, pending: true, failed: false, dataUpdatedAt: 0, errorUpdatedAt: 0 }
    const during = panelReadOf(first.kept as Kept, [pending], 'view')
    expect(during.read.refreshing).toBe(true)
    expect(during.read.loading).toBe(false)
    expect(during.read.result).toBe(first.read.result)
    const next = await runRequest(panelRequests(cpu, ctx(30_000))[0])
    const after = panelReadOf(during.kept, [answered(next, 2)], 'view')
    expect(after.read.refreshing).toBe(false)
    expect(after.read.result?.frames[0].times.length).toBe(done.frames[0].times.length)
  })
})

describe('a read that leaves with the screen', () => {
  it('goes to the store with the abort signal of the panel, so leaving the screen cancels it', async () => {
    const sent = answering(rangeAnswer)
    const off = new AbortController()
    await runRequest(panelRequests(cpu, ctx())[0], off.signal)
    expect(sent[0].signal).toBe(off.signal)
    off.abort()
    expect(sent[0].signal?.aborted).toBe(true)
  })
})

describe('the origin a read says', () => {
  it('names the screen and the panel kind in a header, and nothing of the person, cluster or query', async () => {
    const sent = answering(rangeAnswer)
    await runRequest(panelRequests(cpu, ctx(0, { screen: 'dashboard' }))[0])
    expect(sent[0].headers['X-Kubeast-Query-Origin']).toBe('dashboard/timeseries')
    await runRequest(panelRequests({ ...cpu, queries: [{ refId: 'A', expr: 'up' }] }, ctx(0, { screen: 'explore' }))[0])
    expect(sent[1].headers['X-Kubeast-Query-Origin']).toBe('explore/timeseries')
  })

  it('sends none when the screen is not named', async () => {
    const sent = answering(rangeAnswer)
    await runRequest(panelRequests(cpu, ctx())[0])
    expect(sent[0].headers['X-Kubeast-Query-Origin']).toBeUndefined()
  })
})

describe('the heavy query mark', () => {
  const cost = (over: Partial<ReadCost>): ReadCost => ({ refId: 'A', ms: 100, points: 100, series: 1, ...over })

  it('marks a read that took long or came back big, the slowest first, and not one that did neither', () => {
    expect(heavyOf([cost({})])).toEqual([])
    expect(heavyOf([cost({ ms: HEAVY_MS - 1 }), cost({ points: HEAVY_POINTS - 1 })])).toEqual([])
    const slow = cost({ refId: 'B', ms: HEAVY_MS })
    const big = cost({ refId: 'C', points: HEAVY_POINTS, ms: HEAVY_MS + 500 })
    expect(heavyOf([slow, big]).map((c) => c.refId)).toEqual(['C', 'B'])
  })

  it('says each read\'s time, points and series, and how few points a held range left to ask', () => {
    const t = i18n.t.bind(i18n)
    expect(queryCostText(t, cost({ ms: 2300, points: 8400, series: 35 }))).toBe('A: 2.3 s, 8400 points, 35 series')
    expect(queryCostText(t, cost({ askedPoints: 43, wholePoints: 241 }))).toContain('read 43 of 241 points')
  })

  it('is measured on the read: a panel result carries one cost per read', async () => {
    answering(rangeAnswer)
    const read = await runRequest(panelRequests(cpu, ctx())[0])
    expect(read.cost).toMatchObject({ refId: 'A', series: 1, points: 241 })
    expect(read.cost?.ms).toBeGreaterThanOrEqual(0)
    const merged = panelReadOf(null, [{ skipped: false, pending: false, failed: false, data: read, dataUpdatedAt: 1, errorUpdatedAt: 0 }]).read.result
    expect(merged?.costs).toHaveLength(1)
  })
})

describe('logs read in growing windows', () => {
  const END = FROM + 48 * HOUR

  it('reads a range of an hour or less at once', () => {
    expect(logWindows(END - LOG_WINDOW_MIN_RANGE_MS, END)).toEqual([{ startMs: END - LOG_WINDOW_MIN_RANGE_MS, endMs: END }])
  })

  it('cuts a longer one newest first at 15 m, 6 h, 12 h and 24 h, the windows not touching and holding the whole range', () => {
    const w = logWindows(END - 72 * HOUR, END)
    expect(w.map((x) => END - x.endMs)).toEqual([0, 15 * 60_000, 6 * HOUR, 12 * HOUR, 24 * HOUR])
    expect(w[0].startMs).toBe(END - 15 * 60_000)
    expect(w.at(-1)?.startMs).toBe(END - 72 * HOUR)
    // an older window ends where the newer one starts: no gap for a line between them, and the store ends a window before its end
    for (let i = 1; i < w.length; i++) expect(w[i].endMs).toBe(w[i - 1].startMs)
  })

  it('stops at the first window that fills the lines asked for', async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => ({ ts: new Date(FROM + i).toISOString(), namespace: 'web', pod: 'p', container: 'c', line: `l${i}` }))
    const sent = answering(() => ({ lines: lines(1000), truncated: true, bytes: 1 }))
    const request = panelRequests({ kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="web"}' }] }, ctx(0, { toMs: END, fromMs: END - 24 * HOUR, logStore: 'loki' }))[0]
    const read = await runRequest(request)
    expect(sent).toHaveLength(1)
    expect(new Date(String(sent[0].params.start)).getTime()).toBe(END - 15 * 60_000)
    expect(read.logs).toHaveLength(1000)
    expect(read.logsTruncated).toBe(true)
  })

  it('reads the next older window for the lines still missing, and only those', async () => {
    const sent = answering((s) => ({ lines: Array.from({ length: Number(s.params.limit) === 1000 ? 300 : Math.min(300, Number(s.params.limit)) }, (_, i) => ({ ts: new Date(FROM + i).toISOString(), namespace: 'n', pod: 'p', container: 'c', line: 'x' })), truncated: false, bytes: 1 }))
    const request = panelRequests({ kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="web"}' }] }, ctx(0, { toMs: END, fromMs: END - 24 * HOUR, logStore: 'loki' }))[0]
    const read = await runRequest(request)
    expect(sent.map((s) => s.params.limit)).toEqual([1000, 700, 400, 100])
    expect(read.logs).toHaveLength(1000)
    expect(read.logsTruncated).toBe(false)
  })
})

describe('a query that uses another panel\'s', () => {
  const panels: Record<string, Panel> = {
    a: { kind: 'timeseries', title: 'A', queries: [{ refId: 'A', expr: 'sum(up)' }, { refId: 'B', expr: 'sum(down)' }] },
    b: { kind: 'stat', title: 'B', queries: [{ refId: 'A', expr: ' sum(up) ' }] },
    c: { kind: 'stat', title: 'C', queries: [{ refId: 'A', expr: 'sum(up)', instant: true }, { refId: 'B', expr: 'sum(down)', hide: true }] },
    t: { kind: 'text', title: 'T' },
  }

  it('finds the query written a second time, not the instant one or the hidden one', () => {
    expect(duplicateQueries(panels)).toEqual([{ panel: 'b', refId: 'A', of: { panel: 'a', refId: 'A' } }])
  })

  it('turns it into a shared query and then it is no longer found', () => {
    const shared = shareDuplicate(panels, duplicateQueries(panels)[0])
    expect(duplicateQueries(shared)).toEqual([])
    expect(shared.a).toBe(panels.a)
  })

  it('reads as the source panel\'s query, with its own refId and legend, and asks the same of the store', () => {
    const shared = shareDuplicate({ ...panels, b: { ...panels.b, queries: [{ refId: 'A', expr: 'old', legend: 'mine' }] } }, { panel: 'b', refId: 'A', of: { panel: 'a', refId: 'A' } })
    const read = withSharedQueries(shared.b, shared)
    expect(read.queries?.[0]).toMatchObject({ refId: 'A', expr: 'sum(up)', legend: 'mine' })
    const own = panelRequests(panels.a, ctx())[0]
    const dependent = panelRequests({ ...read, kind: 'timeseries' }, ctx())[0]
    expect(requestKey(dependent)).toEqual(requestKey(own))
  })

  it('leaves a query as written when its source is missing, hidden or itself shared', () => {
    const lost: Panel = { kind: 'stat', queries: [{ refId: 'A', expr: 'mine', ext: { sharedFrom: { panel: 'zzz', refId: 'A' } } }] }
    expect(withSharedQueries(lost, panels).queries?.[0].expr).toBe('mine')
    const hidden: Panel = { kind: 'stat', queries: [{ refId: 'A', expr: 'mine', ext: { sharedFrom: { panel: 'c', refId: 'B' } } }] }
    expect(withSharedQueries(hidden, panels).queries?.[0].expr).toBe('mine')
    const chain: Record<string, Panel> = { ...panels, s: { kind: 'stat', queries: [{ refId: 'A', expr: 'x', ext: { sharedFrom: { panel: 'a', refId: 'A' } } }] } }
    const again: Panel = { kind: 'stat', queries: [{ refId: 'A', expr: 'mine', ext: { sharedFrom: { panel: 's', refId: 'A' } } }] }
    expect(withSharedQueries(again, chain).queries?.[0].expr).toBe('mine')
  })
})

describe('the size gate', () => {
  it('holds a picture past either limit and lets one within them through', () => {
    expect(gateOf({ nodes: 200, edges: 400 })).toEqual({ blocked: false, over: null })
    expect(gateOf({ nodes: 201, edges: 0 })).toEqual({ blocked: true, over: 'nodes' })
    expect(gateOf({ nodes: 5, edges: 401 })).toEqual({ blocked: true, over: 'edges' })
  })

  it('draws a held picture only behind Show anyway', () => {
    const page = (nodes: number) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(SizeGate, { counts: { nodes, edges: 1 }, children: createElement('div', { 'data-testid': 'the-picture' }) })))
    const big = page(500)
    expect(big).toContain('data-testid="size-gate"')
    expect(big).toContain('Show anyway')
    expect(big).not.toContain('the-picture')
    expect(page(10)).toContain('the-picture')
  })
})
