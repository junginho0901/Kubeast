import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// the AI button needs the query client and the cluster list: it is drawn in ../ai/AskNoteButton.test.ts
vi.mock('../ai/AskNote', () => ({ default: () => null, AskNoteScope: ({ children }: { children: unknown }) => children }))

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import type { FoundTrace } from '../api'
import { addDashboardsStrings, DASHBOARDS_CATALOGS } from '../strings'
import TraceSearchTable from './TraceSearchTable'
import TraceInsights from './TraceInsights'
import TraceDiffTable from './diff/TraceDiffTable'
import TraceFiles, { CutNotices } from './upload/TraceFiles'
import { TraceWaterfall } from './TraceWaterfall'
import { parseTraceFile } from './upload/parseTraceFile'
import { dashboardsModule } from '../contract'
import type { TraceAnswer, TraceSpan } from './traceModel'

// The trace search's scatter and comparison pick, the comparison table, the insights tables and the file window, drawn
// from what is in hand: none of them reads, and the file window holds nothing until a file is chosen.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const html = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node)))

const found = (id: string, start: string, ms: number, attrs: Record<string, string> = {}): FoundTrace => ({ traceId: id, matched: 1, spans: [{ spanId: `${id}s`, name: 'op', start, durationMs: ms, attributes: { 'service.name': 'web', ...attrs } }] })
const sp = (spanId: string, service: string, parentSpanId: string | undefined, ms: number): TraceSpan => ({ spanId, parentSpanId, service, name: service === 'web' ? 'GET /x' : 'query', start: '2026-01-01T00:00:00Z', durationMs: ms })
const trace = (traceId: string, spans: TraceSpan[]): TraceAnswer => ({ traceId, spans, total: spans.length, hidden: 0, errors: 0, truncated: false })

describe('the trace search table', () => {
  it('draws the scatter with "M of N", a cross for a failed trace, and a checkbox a row', () => {
    const out = html(createElement(TraceSearchTable, {
      title: 'Search',
      traces: [found('aa01', '2026-01-01T00:00:00Z', 10), found('bb02', '2026-01-01T00:01:00Z', 90, { status: 'error' }), found('cc03', '2026-01-01T00:02:00Z', 20)],
    }))
    expect(out).toContain('data-testid="trace-scatter"')
    expect(out).toContain('3 of 3 traces')
    expect(out.match(/data-testid="trace-scatter-point"/g)).toHaveLength(3)
    expect(out.match(/data-error="true"/g)).toHaveLength(1)
    expect(out.match(/data-testid="trace-search-pick"/g)).toHaveLength(3)
    expect(out).toContain('data-testid="trace-compare-hint"')
    expect(out).not.toContain('data-testid="trace-compare-link"')
    expect(out).toContain('data-testid="trace-files-link"')
  })
})

describe('the comparison and the insights', () => {
  const a = trace('aa01', [sp('1', 'web', undefined, 100), sp('2', 'db', '1', 40)])
  const b = trace('bb02', [sp('9', 'web', undefined, 220), sp('8', 'db', '9', 160)])

  it('names the biggest change in words, and a state a row', () => {
    const out = html(createElement(TraceDiffTable, { a, b }))
    expect(out).toContain('data-testid="trace-diff-summary"')
    expect(out).toContain('The biggest change: web GET /x')
    expect(out.match(/data-testid="trace-diff-row"/g)).toHaveLength(2)
    expect(out).toContain('Slower in B')
  })

  it('draws the dependency list "by N traces" and one quality row a trace', () => {
    const out = html(createElement(TraceInsights, { traces: [a, b] }))
    expect(out).toContain('By 2 traces')
    expect(out.match(/data-testid="trace-deps-row"/g)).toHaveLength(1)
    expect(out.match(/data-testid="trace-quality-row"/g)).toHaveLength(2)
  })
})

describe('the file window', () => {
  it('holds nothing and reads nothing until a file is chosen, and parsing makes no request', () => {
    let requests = 0
    const adapter = client.defaults.adapter
    client.defaults.adapter = async (config) => {
      requests++
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }
    try {
      const out = html(createElement(TraceFiles))
      expect(out).toContain('data-testid="trace-files-input"')
      expect(out).not.toContain('data-testid="trace-files-row"')
      parseTraceFile('x.json', '{"data":[{"traceID":"ab","processes":{},"spans":[]}]}')
      expect(requests).toBe(0)
    } finally {
      client.defaults.adapter = adapter
    }
  })

  it('says a file holds more traces than it shows, and a file trace cut at 2000 spans by the file reader, not the store', () => {
    const out = html(createElement(CutNotices, { results: [{ file: 'many.json', traces: [trace('aa01', [])], errors: [], cutTraces: 10 }, { file: 'few.json', traces: [], errors: [], cutTraces: 0 }] }))
    expect(out.match(/data-testid="trace-files-cut"/g)).toHaveLength(1)
    expect(out).toContain('many.json: the file holds 11 traces; the first 1 are shown.')
    const cut = html(createElement(TraceWaterfall, { trace: { ...trace('aa01', [sp('1', 'web', undefined, 5)]), total: 2500, truncated: true, source: 'file' }, cluster: '' }))
    expect(cut).toContain('The file&#x27;s trace has 2500 spans; the first 1 are shown: errors first, then by start.')
    expect(cut).not.toContain('trace store&#x27;s answer')
    const store = html(createElement(TraceWaterfall, { trace: { ...trace('aa01', [sp('1', 'web', undefined, 5)]), total: 2500, truncated: true }, cluster: '' }))
    expect(store).toContain('trace store&#x27;s answer kept the first 1 of 2500 spans')
  })

  it('has the same keys in English and Korean for the new strings', () => {
    const keys = (o: unknown, p = ''): string[] => (typeof o === 'object' && o !== null ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}.${k}`)) : [p])
    const pick = (c: unknown) => {
      const traces = (c as { dashboards: { traces: Record<string, unknown> } }).dashboards.traces
      return ['compare', 'files', 'scatter', 'deps', 'quality'].flatMap((k) => keys(traces[k], k)).filter((k) => !/_(one|other)$/.test(k)).sort()
    }
    expect(pick(DASHBOARDS_CATALOGS.ko)).toEqual(pick(DASHBOARDS_CATALOGS.en))
  })

  it('is opened by its own overlay and nothing else', () => {
    expect(dashboardsModule.overlays?.map((o) => o.id)).toContain('dashboards-trace-files')
  })
})
