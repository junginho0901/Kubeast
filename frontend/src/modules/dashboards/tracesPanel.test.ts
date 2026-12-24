import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { MODULES, enabledModules, moduleOverlays } from '@/modules/registry'
import { panelRequests, runRequest, traceIdOfQuery, traceKey, type PanelContext } from './queries'
import { panelShown, panelState } from './panelState'
import { DRAWN_KINDS, isDrawn, type Panel } from './model'
import type { PanelResult } from './panels/common'
import TracesPanel from './panels/TracesPanel'
import TraceWaterfall from './traces/TraceWaterfall'
import { TraceView } from './traces/TraceDrawer'
import { waterfallOf, WATERFALL_MAX_SPANS } from './traces/waterfall'
import { traceIdOf, withTrace, withoutTrace } from './traces/traceParam'
import type { TraceAnswer, TraceSpan } from './traces/traceModel'
import { addDashboardsStrings } from './strings'

// the trace view tells the floating chat what it shows (traces/traceLayer.test.ts holds what); no page context here
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

// The traces panel, the eighth kind the screens draw: the one trace its query names (a trace ID, often $traceId) as a
// waterfall of its spans in the reader's scope (TraceWaterfall: under their parents, a bar on the trace's time, a pane
// of a span's attributes with the actions others put there, at most 200 rows and "n more"), and the same waterfall in
// the trace view over any screen for ?trace=. The answers come through the API client from a fake gateway.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

type Sent = { url: string; params: Record<string, unknown> }
function answering(answer: unknown): Sent[] {
  const sent: Sent[] = []
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
    return { data: answer, status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}

const ID = '0af7651916cd43dd8448eb211c80319c'
const T0 = Date.UTC(2026, 11, 4, 0, 10, 0)
const at = (ms: number) => new Date(T0 + ms).toISOString()
const span = (spanId: string, parentSpanId: string | undefined, startMs: number, durationMs: number, extra: Partial<TraceSpan> = {}): TraceSpan =>
  ({ spanId, ...(parentSpanId ? { parentSpanId } : {}), service: 'cart', namespace: 'apps', name: spanId, start: at(startMs), durationMs, ...extra })
const TRACE: TraceAnswer = {
  traceId: ID, total: 6, hidden: 2, errors: 1, truncated: false,
  spans: [
    span('db', 'handler', 30, 20, { status: 'ERROR', statusMessage: 'timeout', service: 'db' }),
    span('root', undefined, 0, 100, { attributes: { 'http.route': '/cart', 'http.status_code': '500' } }),
    span('handler', 'root', 10, 80),
    span('orphan', 'outside-scope', 50, 10, { service: 'front' }),
  ],
}

const FROM = T0 - 3_600_000
const ctx: PanelContext = { cluster: 'kind-a', fromMs: FROM, toMs: T0 + 3_600_000, widthPx: 600, scope: { variables: [{ name: 'traceId', kind: 'textbox', value: [ID], text: [ID], options: [] }], fromMs: FROM, toMs: T0 }, utcOffsetSec: 0, dashboard: 'd-7f3a' }
const tracesPanel = (expr: string): Panel => ({ kind: 'traces', title: 'The trace', queries: [{ refId: 'A', store: 'tempo', expr }] })
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

describe('the traces panel', () => {
  it('is the eighth kind the screens draw', () => {
    expect(DRAWN_KINDS.slice(0, 8)).toEqual(['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'logs', 'text', 'traces'])
    expect(isDrawn('traces')).toBe(true)
  })

  it('is one of the 30 kinds the screens draw (a kind added or taken out moves this number, the AI list and the Go test with it)', () => {
    expect(DRAWN_KINDS).toHaveLength(30)
    expect(DRAWN_KINDS).toContain('nativehistogram')
  })

  it('names its trace by an ID, a variable holding one, or a TraceQL filter of that ID alone', () => {
    expect(traceIdOfQuery(` ${ID.toUpperCase()} `)).toBe(ID)
    expect(traceIdOfQuery(`{ trace:id = "${ID}" }`)).toBe(ID)
    for (const q of ['', '{ status = error }', `${ID}0`, `{ trace:id = "${ID}" && status = error }`, 'xyz']) expect(traceIdOfQuery(q), q).toBeNull()
    expect(panelRequests(tracesPanel('$traceId'), ctx)).toEqual([{ kind: 'trace', refId: 'A', cluster: 'kind-a', traceId: ID, dashboard: 'd-7f3a' }])
    const empty = { ...ctx, scope: { ...ctx.scope, variables: [{ name: 'traceId', kind: 'textbox', value: [''], text: [''], options: [] }] } }
    expect(panelRequests(tracesPanel('$traceId'), empty)).toEqual([{ kind: 'skipped', refId: 'A', reason: 'traceId', store: 'tempo' }])
    expect(panelRequests({ ...tracesPanel('up'), queries: [{ refId: 'A', expr: 'up' }] }, ctx)).toEqual([{ kind: 'skipped', refId: 'A', reason: 'store', store: 'prometheus' }])
  })

  it('reads its one trace by ID through the query routes, the same key whatever the range, and draws it as a waterfall', async () => {
    const sent = answering(TRACE)
    const [r] = panelRequests(tracesPanel('$traceId'), ctx)
    const read = await runRequest(r)
    expect(sent).toEqual([{ url: '/obs/traces/trace', params: { id: ID, dashboard: 'd-7f3a', cluster: 'kind-a' } }])
    const later = panelRequests(tracesPanel('$traceId'), { ...ctx, fromMs: FROM - 60_000, toMs: T0 + 3_660_000 })[0]
    expect(r.kind === 'trace' && later.kind === 'trace' && traceKey(r.cluster, r.traceId, r.dashboard)).toEqual(traceKey('kind-a', ID, 'd-7f3a'))
    const result: PanelResult = { frames: [], moreSeries: 0, logs: [], logsTruncated: false, trace: read.trace }
    const state = { result, loading: false, refreshing: false, unavailable: false }
    expect(panelState(state)).toBe('shown')
    expect(panelShown(state, 'The trace', 'traces')).toEqual({ title: 'The trace', kind: 'traces', state: 'shown', spans: 4, hidden_spans: 2 })
    const html = draw(createElement(TracesPanel, { panel: tracesPanel('$traceId'), title: 'The trace', result, fromMs: FROM, toMs: T0, cluster: 'kind-a' }))
    expect(html).toContain('data-testid="trace-waterfall"')
    expect(html).toContain(`data-trace="${ID}" data-cluster="kind-a"`)
    expect(html).toContain('2 spans of this trace are outside the cluster or namespaces you may read, and not shown.')
  })
})

describe('the waterfall', () => {
  it('puts each span under its parent by start, a span of a parent not read on top, each bar on the trace time', () => {
    const fall = waterfallOf(TRACE)
    expect(fall.rows.map((r) => [r.span.spanId, r.depth, r.parent])).toEqual([['root', 0, true], ['handler', 1, true], ['db', 2, false], ['orphan', 0, false]])
    expect(fall.rows.map((r) => [Math.round(r.left), Math.round(r.width)])).toEqual([[0, 100], [10, 80], [30, 20], [50, 10]])
    expect(fall.durationMs).toBe(100)
    expect(fall.services).toEqual(['cart', 'db', 'front'])
    expect(fall.more).toBe(0)
  })

  it('draws at most 200 rows of a trace of 10 000 spans and counts the rest', () => {
    const spans = Array.from({ length: 10_000 }, (_, i) => span(`s${i}`, i === 0 ? undefined : `s${Math.floor((i - 1) / 3)}`, i, 5, { service: `svc-${i % 40}` }))
    const big: TraceAnswer = { traceId: ID, total: 10_000, hidden: 0, errors: 0, truncated: false, spans }
    const html = draw(createElement(TraceWaterfall, { trace: big, cluster: 'kind-a' }))
    expect(html.match(/data-testid="trace-span-row"/g)).toHaveLength(WATERFALL_MAX_SPANS)
    expect(html).toContain('9800 more spans, not drawn.')
    expect(waterfallOf(big, 50).rows).toHaveLength(50)
  })

  it("opens a span's pane with its attributes and the actions others put there, and has a text alternative", () => {
    const html = draw(createElement(TraceWaterfall, {
      trace: TRACE, cluster: 'kind-a', openSpanId: 'root',
      renderSpanActions: (s: TraceSpan) => createElement('a', { href: `/logs?span=${s.spanId}`, 'data-testid': 'span-link' }, `Logs of ${s.name}`),
    }))
    expect(html).toContain('data-testid="trace-span-pane"')
    expect(html.match(/data-testid="trace-span-attribute"/g)).toHaveLength(2)
    expect(html).toContain('http.status_code')
    expect(html).toContain('<a href="/logs?span=root" data-testid="span-link">Logs of root</a>')
    expect(html).toMatch(/data-testid="trace-summary">Trace 0af7651916cd43dd8448eb211c80319c: 4 spans of 3 services over 100 ms\. The longest: root of cart, 100 ms\.</)
    // a row is a button that says whether its pane is open
    expect(html).toContain('aria-expanded="true"')
    expect(draw(createElement(TraceWaterfall, { trace: TRACE, cluster: 'kind-a' }))).not.toContain('data-testid="trace-span-pane"')
  })
})

describe('the trace view for ?trace=', () => {
  it('is an address of its own beside the others, which only a trace ID opens', () => {
    expect(traceIdOf(`?detail=Pod/web/a&trace=${ID.toUpperCase()}`)).toBe(ID)
    expect(traceIdOf('?trace=not-hex')).toBeNull()
    expect(withTrace('?var-ns=web', ID)).toBe(`?var-ns=web&trace=${ID}`)
    expect(withoutTrace(`?var-ns=web&trace=${ID}`)).toBe('?var-ns=web')
    expect(withoutTrace(`?trace=${ID}`)).toBe('')
  })

  it("is a window of the dashboards module only, drawn only while the address names a trace", () => {
    const on = moduleOverlays(enabledModules(MODULES, ['dashboards']))
    expect(on.map((o) => o.id)).toEqual(['dashboards-trace', 'dashboards-trace-compare', 'dashboards-trace-files'])
    expect(on[0].when(`?trace=${ID}`)).toBe(true)
    expect(on[0].when('?detail=Trace/x/y')).toBe(false)
    // the comparison and the trace files open on their own parameters, and a trace address opens neither
    expect(on[1].when(`?compare=${ID},ab12`)).toBe(true)
    expect(on[1].when(`?trace=${ID}`)).toBe(false)
    expect(on[2].when('?traceFiles=1')).toBe(true)
    expect(on[2].when(`?trace=${ID}`)).toBe(false)
    expect(moduleOverlays(enabledModules(MODULES, []))).toEqual([])
  })

  it('draws the trace it read on the cluster, and says when it reads none', () => {
    const view = (data?: TraceAnswer, cluster = 'kind-a') => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      if (data) qc.setQueryData(traceKey(cluster, ID), data)
      return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n }, createElement(TraceView, { cluster, traceId: ID })))))
    }
    expect(view(TRACE)).toContain('data-testid="trace-waterfall"')
    expect(view()).toContain('data-testid="trace-view-loading"')
    expect(view(undefined, '')).toContain('data-testid="trace-view-no-cluster"')
  })
})
