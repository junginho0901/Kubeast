import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TraceWaterfall from './TraceWaterfall'
import type { TraceAnswer, TraceSpan } from './traceModel'
import { isTraceNotFound, traceReadView } from './traceReadView'
import {
  ancestorsOf, attributeFilter, barToken, basisValues, durationPercentile, legend, neighbour, searchWords, spanMatches, stepMatch, waterfallOf,
} from './waterfall'

const span = (id: string, parent: string | undefined, startMs: number, durationMs: number, extra: Partial<TraceSpan> = {}): TraceSpan =>
  ({ spanId: id, parentSpanId: parent, name: `op-${id}`, service: 'svc', start: new Date(Date.parse('2026-01-01T00:00:00Z') + startMs).toISOString(), durationMs, ...extra })
const answer = (spans: TraceSpan[]): TraceAnswer => ({ traceId: 'ab12', spans, total: spans.length, hidden: 0, errors: 0, truncated: false })

describe('the waterfall color basis (SZ-G4)', () => {
  const tokens = new Map([['a', 'series-1'], ['b', 'series-2']])
  it('colors by service or kind, by status with fixed colors, and an ERROR span is red under each', () => {
    const ok = span('1', undefined, 0, 1, { service: 'b', kind: 'a', status: 'OK' })
    expect(barToken(ok, 'service', tokens)).toBe('series-2')
    expect(barToken(ok, 'kind', tokens)).toBe('series-1')
    expect(barToken(ok, 'status', tokens)).toBe('state-ok')
    expect(barToken(span('2', undefined, 0, 1), 'status', tokens)).toBe('neutral')
    expect(barToken(span('3', undefined, 0, 1, { status: 'ERROR' }), 'kind', tokens)).toBe('state-crit')
    expect(barToken(span('4', undefined, 0, 1, { service: 'zz' }), 'service', tokens)).toBe('neutral')
  })
  it('lists the values of a basis sorted, none left out of the order', () => {
    expect(basisValues([span('1', undefined, 0, 1, { kind: 'SERVER' }), span('2', undefined, 0, 1, { kind: 'CLIENT' }), span('3', undefined, 0, 1)], 'kind')).toEqual(['CLIENT', 'SERVER'])
  })
  it('draws the basis choice in the waterfall toolbar', async () => {
    const i18n = i18next.createInstance()
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    addDashboardsStrings(i18n)
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(TraceWaterfall, { trace: answer([span('a', undefined, 0, 10)]), cluster: 'k' })))
    expect(html).toContain('data-testid="trace-color-basis"')
    expect(html).not.toContain('trace-match-next')
  })
})

describe('the span pane steps and the attribute filter (SZ-G5 · SZ-K6)', () => {
  const rows = waterfallOf(answer([span('a', undefined, 0, 100), span('b', 'a', 10, 50), span('c', 'b', 20, 10), span('d', 'a', 60, 20)])).rows
  it('finds the row above and below, none past either end', () => {
    expect(neighbour(rows, 'b', -1)?.span.spanId).toBe('a')
    expect(neighbour(rows, 'b', 1)?.span.spanId).toBe('c')
    expect(neighbour(rows, 'a', -1)).toBeUndefined()
    expect(neighbour(rows, rows[rows.length - 1].span.spanId, 1)).toBeUndefined()
    expect(neighbour(rows, null, 1)).toBeUndefined()
  })
  it('makes a filter that finds the same span, quoting a value with a space', () => {
    const s = span('x', undefined, 0, 1, { attributes: { 'db.statement': 'select 1', 'http.route': '/orders' } })
    expect(attributeFilter('http.route', '/orders')).toBe('http.route=/orders')
    const q = attributeFilter('db.statement', 'select 1')
    expect(q).toBe('"db.statement=select 1"')
    expect(searchWords(q)).toEqual(['db.statement=select 1'])
    expect(spanMatches(s, q)).toBe(true)
    expect(spanMatches(s, attributeFilter('db.statement', 'select 2'))).toBe(false)
    expect(spanMatches(s, attributeFilter('http.route', '/orders'))).toBe(true)
    expect(searchWords('a "b c" d')).toEqual(['a', 'b c', 'd'])
  })
})

describe('previous and next match (JG-K3)', () => {
  const rows = waterfallOf(answer([span('a', undefined, 0, 100), span('b', 'a', 10, 50), span('c', 'b', 20, 10), span('d', 'a', 60, 20), span('e', 'd', 61, 5)])).rows
  const ids = (m: ReturnType<typeof stepMatch>) => (m ? [m.row.span.spanId, m.place, m.of] : null)
  const matched = new Set(['b', 'd', 'e'])
  it('goes to the next match after the open row and wraps to the first', () => {
    expect(ids(stepMatch(rows, matched, null, 1))).toEqual(['b', 1, 3])
    expect(ids(stepMatch(rows, matched, 'b', 1))).toEqual(['d', 2, 3])
    expect(ids(stepMatch(rows, matched, 'c', 1))).toEqual(['d', 2, 3])
    expect(ids(stepMatch(rows, matched, 'e', 1))).toEqual(['b', 1, 3])
  })
  it('goes to the previous match and wraps to the last', () => {
    expect(ids(stepMatch(rows, matched, null, -1))).toEqual(['e', 3, 3])
    expect(ids(stepMatch(rows, matched, 'd', -1))).toEqual(['b', 1, 3])
    expect(ids(stepMatch(rows, matched, 'b', -1))).toEqual(['e', 3, 3])
  })
  it('has nothing to go to without a match, and names the rows above a nested one', () => {
    expect(stepMatch(rows, new Set(), 'a', 1)).toBeUndefined()
    expect(ancestorsOf(rows, 'c')).toEqual(['a', 'b'])
    expect(ancestorsOf(rows, 'a')).toEqual([])
  })
})

describe('the percentile badge (SZ-G6)', () => {
  const same = (d: number, i: number) => span(`s${i}`, undefined, i, d, { name: 'GET /x' })
  it('ranks a span among the spans of its name and service already read', () => {
    const spans = [10, 20, 30, 40, 50].map(same)
    expect(durationPercentile(spans[4], spans)).toEqual({ percentile: 100, of: 5 })
    expect(durationPercentile(spans[1], spans)).toEqual({ percentile: 40, of: 5 })
  })
  it('says nothing for fewer than five samples or another service', () => {
    const spans = [10, 20, 30, 40].map(same)
    expect(durationPercentile(spans[0], spans)).toBeNull()
    const mixed = [...[10, 20, 30, 40, 50].map(same), span('o', undefined, 0, 5, { name: 'GET /x', service: 'other' })]
    expect(durationPercentile(mixed[5], mixed)).toBeNull()
  })
})

describe('a failed read again keeps the trace (JG-G5)', () => {
  const base = { cluster: 'k', notFound: false }
  it('keeps the data on screen when a later read fails, and shows the failure when none succeeded', () => {
    expect(traceReadView({ ...base, hasData: true, failed: true })).toBe('stale')
    expect(traceReadView({ ...base, hasData: true, failed: false })).toBe('shown')
    expect(traceReadView({ ...base, hasData: false, failed: true })).toBe('failed')
    expect(traceReadView({ ...base, hasData: false, failed: true, notFound: true })).toBe('not_found')
    expect(traceReadView({ ...base, hasData: false, failed: false })).toBe('loading')
    expect(traceReadView({ cluster: '', notFound: false, hasData: false, failed: false })).toBe('no_cluster')
  })
})

describe('the colour legend', () => {
  it('lists the values a basis colours with their tokens, ERROR first', () => {
    const spans = [span('1', undefined, 0, 1, { status: 'OK', kind: 'SERVER' }), span('2', undefined, 0, 1, { status: 'ERROR', kind: 'CLIENT' }), span('3', undefined, 0, 1)]
    expect(legend('status', new Map(), spans, 'not set')).toEqual([{ label: 'ERROR', token: 'state-crit' }, { label: 'OK', token: 'state-ok' }, { label: 'not set', token: 'neutral' }])
    expect(legend('kind', new Map([['CLIENT', 'series-1'], ['SERVER', 'series-2']]), spans, 'not set').map((e) => e.label)).toEqual(['ERROR', 'CLIENT', 'SERVER', 'not set'])
  })
})

describe('which 404 is a trace that is not there', () => {
  it('is not one about the trace store', () => {
    expect(isTraceNotFound(404, 'trace not found')).toBe(true)
    expect(isTraceNotFound(404, 'trace store "gone" is not registered on this cluster (it has: main)')).toBe(false)
    expect(isTraceNotFound(404, 'trace store is not configured for this cluster')).toBe(false)
    expect(isTraceNotFound(404, "the trace store's Service tempo/tempo was not found")).toBe(false)
    expect(isTraceNotFound(502, 'trace not found')).toBe(false)
  })
})
