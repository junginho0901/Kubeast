import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueriesObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type uPlot from 'uplot'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), exemplars: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import type { Panel } from './model'
import { panelRequests, type PanelContext } from './queries'
import {
  EXEMPLARS_DRAWN, OFF_KEPT_MS, exemplarKey, exemplarQueries, exemplarRequests, forgetExemplarsOff, hitExemplar, mergeExemplars,
  runExemplars, type ExemplarPoint, type ExemplarResult, type PanelExemplars,
} from './exemplars'
import { withTrace } from './traces/traceParam'
import { drawExemplars, plotOptions } from './panels/timeseries'
import TimeseriesPanel from './panels/TimeseriesPanel'
import type { PanelProps } from './panels/common'
import PanelFrame from './PanelFrame'
import { applyPanelForm, panelForm } from './edit/draft'

// A time series panel's exemplars: which queries read them and when, that two panels asking the same share one read, the
// points the panel draws (one canvas layer, at most EXEMPLARS_DRAWN) and how the pointer and the keys find one, what a
// point opens, and the editor's toggle. The reads go to a mocked queryApi.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
beforeEach(() => {
  forgetExemplarsOff()
  for (const f of Object.values(api)) f.mockReset()
})
afterEach(() => vi.useRealTimers())

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const ctx: PanelContext = { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: [], fromMs: FROM, toMs: TO }, utcOffsetSec: 0 }
const latency: Panel = {
  kind: 'timeseries', title: 'Latency', fieldDefaults: { unit: 's' },
  queries: [
    { refId: 'A', expr: 'histogram_quantile(0.9, sum by (le) (rate(http_seconds_bucket[5m])))', exemplar: true },
    { refId: 'B', expr: 'sum(rate(http_seconds_count[5m]))' },
    { refId: 'C', expr: 'up', instant: true, exemplar: true },
    { refId: 'D', store: 'loki', expr: '{app="web"}', exemplar: true },
  ],
}
const TRACE = '0123456789abcdef0123456789abcdef'
const answer = (n: number, traceEvery = 1) => ({
  available: true, read: n,
  results: [{ metric: { __name__: 'http_seconds_bucket', le: '0.5' }, exemplars: Array.from({ length: n }, (_, i) => ({ t: FROM / 1000 + i * 30, v: 0.1 + i / 1000, labels: { trace_id: TRACE, user: 'u' }, ...(i % traceEvery === 0 ? { traceId: TRACE } : {}) })) }],
})
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('which queries read exemplars', () => {
  it("is a time series panel's range query of Prometheus with its toggle on, with the range and step of its series read", () => {
    const requests = panelRequests(latency, ctx)
    expect(requests.map((r) => [r.refId, r.kind === 'prometheus' ? r.exemplar ?? false : r.kind])).toEqual([['A', true], ['B', false], ['C', false], ['D', 'skipped']])
    const reads = exemplarRequests('timeseries', requests)
    const a = requests[0]
    expect(reads).toEqual([a.kind === 'prometheus' && { refId: 'A', cluster: 'kind-a', expr: a.expr, start: a.start, end: a.end, step: a.step }])
    expect(exemplarKey(reads[0])).toEqual(['dashboards', 'exemplars', 'kind-a', '', a.kind === 'prometheus' && a.expr, reads[0].start, reads[0].end, reads[0].step])
    // another kind draws none, so reads none
    expect(exemplarRequests('stat', requests)).toEqual([])
    expect(exemplarRequests('timeseries', panelRequests({ ...latency, queries: [{ refId: 'A', expr: 'up' }] }, ctx))).toEqual([])
  })
})

describe('when they are read', () => {
  const observe = (enabled: boolean, client: QueryClient) => {
    const observer = new QueriesObserver(client, exemplarQueries(exemplarRequests('timeseries', panelRequests(latency, ctx)), enabled))
    return observer.subscribe(() => {})
  }

  it('reads nothing while the panel is off the screen, in a hidden tab or not yet measured (the gate off)', async () => {
    api.exemplars.mockResolvedValue(answer(3))
    const client = new QueryClient()
    const stop = observe(false, client)
    await flush()
    expect(api.exemplars).not.toHaveBeenCalled()
    stop()
    // a panel frame not yet near the screen asks nothing, its series nor its exemplars
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(PanelFrame, { name: 'p1', panel: latency, title: 'Latency', ctx }))))
    expect(Object.values(api).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('reads once for two panels asking the same, and not again for the same range', async () => {
    api.exemplars.mockResolvedValue(answer(3))
    const client = new QueryClient()
    const stops = [observe(true, client), observe(true, client)]
    await vi.waitFor(() => expect(client.getQueryData(exemplarKey(exemplarRequests('timeseries', panelRequests(latency, ctx))[0]))).toBeDefined())
    const third = observe(true, client)
    await flush()
    expect(api.exemplars).toHaveBeenCalledTimes(1)
    const [cluster, query, start, end, step] = api.exemplars.mock.calls[0]
    const a = panelRequests(latency, ctx)[0]
    expect([cluster, query, start, end, step]).toEqual(['kind-a', a.kind === 'prometheus' && a.expr, a.kind === 'prometheus' && a.start, a.kind === 'prometheus' && a.end, a.kind === 'prometheus' && a.step])
    for (const stop of [...stops, third]) stop()
  })

  it('asks a cluster that answered off nothing more for a minute', async () => {
    const r = exemplarRequests('timeseries', panelRequests(latency, ctx))[0]
    api.exemplars.mockResolvedValue({ off: "the cluster's signal links are off (modules.dashboards.signalLinks)", results: [] })
    let now = 1_000
    const clock = () => now
    expect(await runExemplars(r, undefined, clock)).toEqual({ points: [], more: 0, off: "the cluster's signal links are off (modules.dashboards.signalLinks)" })
    expect((await runExemplars({ ...r, refId: 'Z', start: r.start + 60 }, undefined, clock)).off).toContain('signal links are off')
    expect(api.exemplars).toHaveBeenCalledTimes(1)
    now += OFF_KEPT_MS + 1
    api.exemplars.mockResolvedValue(answer(2))
    expect((await runExemplars(r, undefined, clock)).points).toHaveLength(2)
    expect(api.exemplars).toHaveBeenCalledTimes(2)
  })

  it('takes each point with its series, labels and trace ID, and leaves out what has no place on the axis', async () => {
    const r = exemplarRequests('timeseries', panelRequests(latency, ctx))[0]
    api.exemplars.mockResolvedValue({ available: true, more: 4, results: [{ metric: { __name__: 'http_seconds_bucket', le: '0.5' }, exemplars: [
      { t: 1764806400.5, v: 0.25, labels: { trace_id: TRACE }, traceId: TRACE },
      { t: 1764806460, v: 0.3, labels: { span: 'x' } },
      { t: 'x', v: 1 },
    ] }] })
    const got = await runExemplars(r)
    expect(got.more).toBe(4)
    expect(got.points).toEqual([
      { refId: 'A', t: 1764806400.5, v: 0.25, series: { __name__: 'http_seconds_bucket', le: '0.5' }, seriesName: 'http_seconds_bucket{le="0.5"}', labels: { trace_id: TRACE }, traceId: TRACE },
      { refId: 'A', t: 1764806460, v: 0.3, series: { __name__: 'http_seconds_bucket', le: '0.5' }, seriesName: 'http_seconds_bucket{le="0.5"}', labels: { span: 'x' } },
    ])
    api.exemplars.mockResolvedValue({ available: false, results: [] })
    expect(await runExemplars(r)).toEqual({ points: [], more: 0, unavailable: true })
  })
})

const point = (i: number, v = 1): ExemplarPoint => ({ refId: 'A', t: 1000 + i, v, series: {}, seriesName: 's', labels: {}, ...(i % 2 === 0 ? { traceId: TRACE } : {}) })

describe('what the panel draws', () => {
  it('draws at most EXEMPLARS_DRAWN points, the newest, and counts the rest with what the server left out', () => {
    const many: ExemplarResult = { points: Array.from({ length: 1500 }, (_, i) => point(i)), more: 7 }
    const merged = mergeExemplars([many, { points: [point(-1)], more: 0 }])
    expect(merged.points).toHaveLength(EXEMPLARS_DRAWN)
    expect(merged.more).toBe(1501 - EXEMPLARS_DRAWN + 7)
    expect(merged.points[0].t).toBe(1000 + 1500 - EXEMPLARS_DRAWN)
    expect(merged.points.every((p, i) => i === 0 || merged.points[i - 1].t <= p.t)).toBe(true)
  })

  it('draws them on the canvas as one path of diamonds filled and ringed once, the active one again larger, no element per point', () => {
    // a canvas context that counts each call made of it
    const count: Record<string, number> = {}
    const u = {
      ctx: new Proxy({}, { get: (_, name: string) => () => { count[name] = (count[name] ?? 0) + 1 }, set: () => true }),
      bbox: { left: 0, top: 0, width: 2000, height: 500 },
      valToPos: (v: number, scale: string) => (scale === 'x' ? v - 1000 : 500 - v),
      scales: { y: { min: 0, max: 100 } },
    } as unknown as uPlot
    const points = Array.from({ length: EXEMPLARS_DRAWN }, (_, i) => point(i, i % 150))
    const drawn = drawExemplars(u, { points, fill: 'f', ring: 'r', activeRing: 'a', active: 3 }, 1)
    expect(drawn).toBe(EXEMPLARS_DRAWN)
    expect(count.moveTo).toBe(EXEMPLARS_DRAWN + 1)
    expect(count.fill).toBe(2)
    expect(count.stroke).toBe(2)
    expect(count.clip).toBe(1)
    // a point outside the time axis is not drawn; a value past the y axis is drawn at its edge
    const off = drawExemplars(u, { points: [point(-5000), point(1, 1e9)], fill: 'f', ring: 'r', activeRing: 'a', active: null }, 1)
    expect(off).toBe(1)
    expect(drawExemplars(u, { points: [], fill: 'f', ring: 'r', activeRing: 'a', active: null }, 1)).toBe(0)
  })

  it("gives uPlot the draw and pointer hooks only when asked, beside the cursor's", () => {
    const base = { width: 400, height: 200, fields: [], colors: [], fills: [], axis: 'ax', grid: 'gr', custom: {}, hidden: new Set<number>(), forced: false, fromSec: 0, toSec: 1 }
    expect(plotOptions(base).hooks).toBeUndefined()
    const seen: string[] = []
    const opts = plotOptions({ ...base, onCursor: () => seen.push('cursor'), onPointer: () => seen.push('pointer'), onDraw: () => seen.push('draw') })
    const u = { cursor: { idx: 2 } } as unknown as uPlot
    opts.hooks?.setCursor?.forEach((f) => f?.(u))
    opts.hooks?.draw?.forEach((f) => f?.(u))
    expect(seen).toEqual(['cursor', 'pointer', 'draw'])
  })

  it('finds the point under the pointer by measuring only the points near it in time', () => {
    const points = Array.from({ length: 1000 }, (_, i) => point(i, i % 10))
    let measured = 0
    const pos = { x: (t: number) => { measured++; return (t - 1000) * 10 }, y: (v: number) => 100 - v * 5, t: (left: number) => 1000 + left / 10 }
    expect(hitExemplar(points, { left: 5003, top: 100 - 0 * 5 + 2 }, pos)).toBe(500)
    expect(measured).toBeLessThanOrEqual(3)
    expect(hitExemplar(points, { left: 5005, top: 0 }, pos)).toBeNull()
    expect(hitExemplar(points, { left: -10, top: 50 }, pos)).toBeNull()
    expect(hitExemplar([], { left: 1, top: 1 }, pos)).toBeNull()
  })

  const draw = (exemplars: PanelExemplars, extra: Partial<PanelProps> = {}) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(TimeseriesPanel, {
    panel: latency, title: 'Latency', fromMs: FROM, toMs: TO, exemplars,
    result: { frames: [{ refId: 'A', name: 'p90', labels: {}, times: [FROM / 1000, FROM / 1000 + 60], values: [0.2, 0.3] }], moreSeries: 0, logs: [], logsTruncated: false },
    ...extra,
  })))

  it('says the points and the keys in words, and lists them in the table view with a button that opens each trace', () => {
    const exemplars: PanelExemplars = { points: [point(0, 0.25), point(1, 0.5)], more: 0, loading: false }
    const html = draw(exemplars)
    expect(html).toContain('data-exemplars="2"')
    expect(html).toContain('2 exemplars drawn as points.')
    expect(html).toContain('The [ and ] keys move between the exemplars')
    expect(html).not.toContain('exemplar-open')
    const table = draw(exemplars, { tableView: true, openTrace: () => {} })
    expect(table).toContain('data-testid="panel-exemplar-table"')
    expect(table.split('data-testid="exemplar-open"').length - 1).toBe(1)
    expect(table).toContain(`aria-label="Open the trace ${TRACE}"`)
    expect(table).toContain('>250 ms<')
    // a point without a trace ID, and a table without openTrace, open nothing
    expect(draw(exemplars, { tableView: true })).not.toContain('exemplar-open')
    expect(draw({ points: [], more: 0, loading: false })).not.toContain('exemplars drawn')
  })
})

describe('what a point opens', () => {
  it("puts the trace in the address's trace parameter, the other parameters kept", () => {
    expect(withTrace('from=now-6h&to=now&var-pod=a&trace=old', TRACE)).toBe(`?from=now-6h&to=now&var-pod=a&trace=${TRACE}`)
    expect(withTrace('', TRACE)).toBe(`?trace=${TRACE}`)
  })
})

describe("the editor's toggle", () => {
  it('writes exemplar only when on and on a Prometheus query, and an exemplar: false the import kept goes with it', () => {
    const imported: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up', ext: { exemplar: false, datasource: { uid: 'p' } } }, { refId: 'B', store: 'loki', expr: '{a="b"}' }] }
    const form = panelForm(imported)
    form.queries[0].exemplar = true
    form.queries[1].exemplar = true
    const out = applyPanelForm(imported, form)
    expect(out.queries?.[0]).toEqual({ refId: 'A', store: 'prometheus', expr: 'up', exemplar: true, ext: { datasource: { uid: 'p' } } })
    expect(out.queries?.[1]).toEqual({ refId: 'B', store: 'loki', expr: '{a="b"}' })
    const off = panelForm(out)
    off.queries[0].exemplar = false
    expect(applyPanelForm(out, off).queries?.[0]).toEqual({ refId: 'A', store: 'prometheus', expr: 'up', ext: { datasource: { uid: 'p' } } })
  })
})
