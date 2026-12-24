import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { layoutOf, NODE_W } from '../panels/nodeGraph'
import { depCalls, spaced } from './depGraph'
import TraceInsights from './TraceInsights'
import type { TraceAnswer, TraceSpan } from './traceModel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const chain = Array.from({ length: 9 }, (_, i) => ({ from: `s${i}`, to: `s${i + 1}`, calls: 2, traces: 1, errors: 0 }))

describe('the dependency graph', () => {
  it('gives a long chain a column per service when asked, and six by default', () => {
    const columns = (maxLayers?: number) => new Set(layoutOf(depCalls(chain), { errorsOnly: false, maxLayers }).nodes.map((n) => n.x)).size
    expect(columns(10)).toBe(10)
    expect(columns()).toBe(6)
  })

  it('moves the boxes closer or farther apart and keeps their order', () => {
    const base = layoutOf(depCalls(chain), { errorsOnly: false, maxLayers: 10 })
    const width = (d: 'compact' | 'normal' | 'wide') => spaced(base, d).width
    expect(width('normal')).toBe(base.width)
    expect(width('compact')).toBe(9 * (NODE_W + 30) + NODE_W)
    expect(width('wide')).toBeGreaterThan(base.width)
    expect(spaced(base, 'compact').nodes.map((n) => n.id)).toEqual(base.nodes.map((n) => n.id))
  })

  it('is drawn above the table from the traces in hand', () => {
    const sp = (spanId: string, service: string, parentSpanId?: string): TraceSpan => ({ spanId, parentSpanId, service, name: spanId, start: '2026-01-01T00:00:00Z', durationMs: 1 })
    const trace: TraceAnswer = { traceId: 't', spans: [sp('1', 'web'), sp('2', 'api', '1'), sp('3', 'db', '2')], total: 3, hidden: 0, errors: 0, truncated: false }
    const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TraceInsights, { traces: [trace] }))))
    expect(out.match(/data-testid="nodegraph-node"/g)).toHaveLength(3)
    expect(out.match(/data-testid="nodegraph-edge"/g)).toHaveLength(2)
    expect(out.match(/data-testid="trace-deps-row"/g)).toHaveLength(2)
    expect(out).toContain('data-testid="trace-deps-density"')
  })

  it('does not draw a service with a failed span as healthy, called or not', () => {
    const sp = (spanId: string, service: string, parentSpanId?: string, status?: TraceSpan['status']): TraceSpan => ({ spanId, parentSpanId, service, status, name: spanId, start: '2026-01-01T00:00:00Z', durationMs: 1 })
    const trace: TraceAnswer = { traceId: 't', spans: [sp('1', 'web', undefined, 'ERROR'), sp('2', 'api', '1', 'ERROR'), sp('3', 'db', '2')], total: 3, hidden: 0, errors: 2, truncated: false }
    const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TraceInsights, { traces: [trace] }))))
    expect(out.match(/data-testid="nodegraph-node" data-health="error"/g)).toHaveLength(2)
    expect(out.match(/data-testid="nodegraph-node" data-health="ok"/g)).toHaveLength(1)
    expect(out.match(/data-testid="nodegraph-edge" data-token="state-crit"/g)).toHaveLength(1)
  })
})
