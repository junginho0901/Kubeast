import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// the AI button needs the query client and the cluster list: it is drawn in ../ai/AskNoteButton.test.ts
vi.mock('../ai/AskNote', () => ({ default: () => null, AskNoteScope: ({ children }: { children: unknown }) => children }))

import en from '@/i18n/locales/en.json'
import type { FoundTrace, TraceSearchRead } from '../api'
import { addDashboardsStrings } from '../strings'
import TraceSearchTable from './TraceSearchTable'
import TraceInsights from './TraceInsights'
import TraceDiffTable from './diff/TraceDiffTable'
import { diffTraces } from './diff/traceDiff'
import { focusEdges, type DepEdge } from './deepDeps'
import { serviceSearches } from './searchLinks'
import { searchKey, sortTraceRows, traceRows, tracesShown } from './traceSearch'
import { buildTempoQuery, EMPTY_TEMPO, tempoProblem } from '../explore/builders/tempoBuilder'
import type { TraceAnswer, TraceSpan } from './traceModel'

// TR1b: the search table's time, sorts and "Load more", the compare screen's counts and its one-line reason, the empty
// call table's search links, the focus service and the span scope of the TraceQL builder. None of them reads while drawn.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const html = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node)))

const found = (id: string, matched: number, errors: number): FoundTrace => ({
  traceId: id,
  matched,
  spans: Array.from({ length: matched }, (_, i) => ({ spanId: `${id}${i}`, name: 'op', start: '2026-01-01T00:00:00Z', durationMs: 5, attributes: { 'service.name': 'web', ...(i < errors ? { status: 'error' } : {}) } })),
})
const sp = (spanId: string, service: string, parentSpanId: string | undefined, ms = 10, start = '2026-01-01T00:00:00Z'): TraceSpan => ({ spanId, parentSpanId, service, name: 'q', start, durationMs: ms })
const trace = (traceId: string, spans: TraceSpan[]): TraceAnswer => ({ traceId, spans, total: spans.length, hidden: 0, errors: 0, truncated: false })
const read: TraceSearchRead = { cluster: 'c', expr: '{ }', start: 'a', end: 'b', limit: 2, spss: 3 }

describe('search sorts', () => {
  const rows = traceRows([found('a', 3, 0), found('b', 1, 1), found('c', 2, 2)])
  it('counts the failed matched spans and sorts by span count and by failed count', () => {
    expect(rows.map((r) => r.errors)).toEqual([0, 1, 2])
    expect(sortTraceRows(rows, { key: 'matched', desc: true }).map((r) => r.traceId)).toEqual(['a', 'c', 'b'])
    expect(sortTraceRows(rows, { key: 'errors', desc: true }).map((r) => r.traceId)).toEqual(['c', 'b', 'a'])
    expect(sortTraceRows(rows, { key: 'errors', desc: false }).map((r) => r.traceId)).toEqual(['a', 'b', 'c'])
  })
})

describe('what Load more read stays with the panel read', () => {
  const s = { expr: '{ }', start: 'a', end: 'b', limit: 20 }
  const more = { key: searchKey(s, '100'), traces: [found('x', 1, 0)] }
  it('stays when the panel draws again with the same read in a new array', () => {
    const again = [found('a', 1, 0)]
    expect(tracesShown(more, searchKey({ ...s }, '100'), again)).toBe(more.traces)
  })
  it('goes back to what the panel read when the panel read again', () => {
    const given = [found('a', 1, 0)]
    expect(tracesShown(more, searchKey(s, '200'), given)).toBe(given)
    expect(tracesShown(more, searchKey({ ...s, end: 'c' }, '100'), given)).toBe(given)
    expect(tracesShown(null, searchKey(s, '100'), given)).toBe(given)
  })
})

describe('the search table header', () => {
  it('says how many traces and how long the search took, and the new hint', () => {
    const out = html(createElement(TraceSearchTable, { title: 'S', traces: [found('a', 1, 0), found('b', 1, 0)], tookMs: 123.4 }))
    expect(out).toContain('2 traces, searched in 123 ms')
    expect(out).toContain('see their call paths')
  })
  it('offers Load more only when the search came back full and below the most', () => {
    const full = html(createElement(TraceSearchTable, { title: 'S', traces: [found('a', 1, 0), found('b', 1, 0)], search: read }))
    expect(full).toContain('data-testid="trace-more"')
    expect(full).toContain('up to 22')
    const short = html(createElement(TraceSearchTable, { title: 'S', traces: [found('a', 1, 0)], search: read }))
    expect(short).not.toContain('data-testid="trace-more"')
    const top = html(createElement(TraceSearchTable, { title: 'S', traces: [found('a', 1, 0), found('b', 1, 0)], search: { ...read, limit: 100 } }))
    expect(top).not.toContain('data-testid="trace-more"')
    const none = html(createElement(TraceSearchTable, { title: 'S', traces: [found('a', 1, 0), found('b', 1, 0)] }))
    expect(none).not.toContain('data-testid="trace-more"')
  })
})

describe('the comparison', () => {
  it('counts the spans of each path in A and B and gives the reason for two traces', () => {
    const a = trace('aa', [sp('1', 'web', undefined), sp('2', 'db', '1'), sp('3', 'db', '1'), sp('4', 'db', '1')])
    const b = trace('bb', [sp('1', 'web', undefined), sp('2', 'db', '1')])
    const d = diffTraces(a, b)
    const db1 = d.rows.find((r) => r.path === 'web q > db q')
    expect(db1).toMatchObject({ countA: 3, countB: 1 })
    expect(d.rows.find((r) => r.path === 'web q > db q #3')).toMatchObject({ countA: 3, countB: 1, state: 'only_a' })
    const out = html(createElement(TraceDiffTable, { a, b }))
    expect(out).toContain('×3')
    expect(out).toContain('data-testid="trace-compare-why"')
  })
})

describe('the call table', () => {
  const edges: DepEdge[] = [
    { from: 'web', to: 'api', calls: 1, traces: 1, errors: 0 },
    { from: 'api', to: 'db', calls: 1, traces: 1, errors: 0 },
    { from: 'api', to: 'cache', calls: 1, traces: 1, errors: 0 },
    { from: 'web', to: 'cdn', calls: 1, traces: 1, errors: 0 },
    { from: 'cache', to: 'api', calls: 1, traces: 1, errors: 0 },
  ]
  it('keeps the callers above a service and the callees below it, not the other branches', () => {
    expect(focusEdges(edges, 'db').map((e) => `${e.from}>${e.to}`).sort()).toEqual(['api>cache', 'api>db', 'cache>api', 'web>api'])
    expect(focusEdges(edges, 'cdn').map((e) => `${e.from}>${e.to}`)).toEqual(['web>cdn'])
    expect(focusEdges([], 'x')).toEqual([])
  })
  it('draws the focus choice with a call and the search links without one', () => {
    const withCall = html(createElement(TraceInsights, { traces: [trace('t', [sp('1', 'web', undefined), sp('2', 'db', '1')])] }))
    expect(withCall).toContain('data-testid="trace-deps-focus"')
    expect(withCall).not.toContain('data-testid="trace-deps-search"')
    const none = html(createElement(TraceInsights, { traces: [trace('t', [sp('1', 'web', undefined), sp('2', 'web', '1'), sp('3', 'job', undefined)])], cluster: 'prod' }))
    expect(none).toContain('data-testid="trace-deps-search"')
    expect(none).toContain('Search traces of web')
  })
  it('makes one search address a service, busiest first, at most three, from the traces time and the cluster', () => {
    const t = trace('t', [sp('1', 'a', undefined, 1000, '2026-01-01T00:00:00Z'), sp('2', 'a', undefined), sp('3', 'b', undefined), sp('4', 'c', undefined), sp('5', 'd', undefined), sp('6', 'x"y', undefined), sp('7', '', undefined)])
    const out = serviceSearches([t], 'prod')
    expect(out.map((s) => s.service)).toEqual(['a', 'b', 'c'])
    const u = new URL(out[0].href, 'http://x')
    expect(u.pathname).toBe('/explore')
    expect(u.searchParams.get('expr')).toBe('{ resource.service.name = "a" }')
    expect(u.searchParams.get('store')).toBe('tempo')
    expect(u.searchParams.get('cluster')).toBe('prod')
    const from = Date.parse('2026-01-01T00:00:00Z') - 15 * 60_000
    const to = Date.parse('2026-01-01T00:00:01Z') + 15 * 60_000
    expect(Number(u.searchParams.get('from'))).toBe(from)
    expect(Number(u.searchParams.get('to'))).toBe(to)
    expect(new URL(serviceSearches([t], undefined)[0].href, 'http://x').searchParams.has('cluster')).toBe(false)
    const quoted = serviceSearches([trace('q', [sp('1', 'x"y', undefined)])])
    expect(new URL(quoted[0].href, 'http://x').searchParams.get('expr')).toBe('{ resource.service.name = "x\\"y" }')
    expect(serviceSearches([trace('e', [])])).toEqual([])
  })
})

describe('the span scope of the builder', () => {
  it('writes root as nestedSetParent < 0 and entrypoint as kind = server, ahead of the other tests', () => {
    expect(buildTempoQuery({ ...EMPTY_TEMPO, spanScope: 'root' })).toBe('{ nestedSetParent < 0 }')
    expect(buildTempoQuery({ ...EMPTY_TEMPO, spanScope: 'entry', service: 'cart', status: 'error' })).toBe('{ kind = server && resource.service.name = "cart" && status = error }')
    expect(buildTempoQuery({ ...EMPTY_TEMPO, spanScope: 'all', service: 'cart' })).toBe('{ resource.service.name = "cart" }')
    expect(tempoProblem(EMPTY_TEMPO)).toBe('empty')
    expect(tempoProblem({ ...EMPTY_TEMPO, spanScope: 'root' })).toBeNull()
  })
})
