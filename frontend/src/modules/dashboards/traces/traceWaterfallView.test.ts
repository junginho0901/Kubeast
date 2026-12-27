import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TraceWaterfall from './TraceWaterfall'
import type { TraceAnswer, TraceSpan } from './traceModel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

const span = (id: string, parent: string | undefined, startMs: number, durationMs: number, extra: Partial<TraceSpan> = {}): TraceSpan =>
  ({ spanId: id, parentSpanId: parent, name: `op-${id}`, service: 'svc', start: new Date(Date.parse('2026-01-01T00:00:00Z') + startMs).toISOString(), durationMs, ...extra })
const answer = (spans: TraceSpan[]): TraceAnswer => ({ traceId: 'ab12', spans, total: spans.length, hidden: 0, errors: 0, truncated: false })

describe('the trace view of 9-26 · 9-15 · 9-14 · 9-24', () => {
  const plain = answer([span('a', undefined, 0, 100), span('b', 'a', 10, 50)])

  it('draws a time axis, view buttons and the download buttons, and no GenAI column without a gen_ai attribute', () => {
    const html = draw(createElement(TraceWaterfall, { trace: plain, cluster: 'k' }))
    expect(html).toContain('data-testid="trace-axis"')
    expect(html).toContain('data-testid="trace-view-stats"')
    expect(html).toContain('data-testid="trace-download-jaeger"')
    expect(html).toContain('data-testid="trace-download-otlp"')
    expect(html).not.toContain('trace-tokens')
    expect(html).not.toContain('trace-genai-icon')
    expect(html).not.toContain('data-critical')
  })

  it('offers the fold button for a parent row, as a button a keyboard reaches', () => {
    const html = draw(createElement(TraceWaterfall, { trace: plain, cluster: 'k' }))
    expect(html.match(/data-testid="trace-fold"/g)).toHaveLength(1)
    expect(html.match(/data-row-button/g)).toHaveLength(2)
  })

  it('draws the GenAI icon, the token column and the input and output sections only for a gen_ai span', () => {
    const g = span('g', 'a', 20, 10, { attributes: { 'gen_ai.request.model': 'm1', 'gen_ai.usage.input_tokens': '12', 'gen_ai.usage.output_tokens': '3', 'gen_ai.prompt.0.content': 'hello', 'gen_ai.completion.0.content': 'world', other: 'x' } })
    const html = draw(createElement(TraceWaterfall, { trace: answer([span('a', undefined, 0, 100), g]), cluster: 'k', openSpanId: 'g' }))
    expect(html).toContain('data-testid="trace-genai-icon"')
    expect(html).toContain('12 / 3')
    expect(html).toContain('data-testid="trace-genai-input">hello<')
    expect(html).toContain('data-testid="trace-genai-output">world<')
    expect(html.match(/data-testid="trace-span-attribute"/g)).toHaveLength(6)
    // a span of the same trace that is not GenAI has an empty token cell and no sections
    const other = draw(createElement(TraceWaterfall, { trace: answer([span('a', undefined, 0, 100), g]), cluster: 'k', openSpanId: 'a' }))
    expect(other).not.toContain('trace-genai-input')
  })

  it('has accordion sections whose buttons say whether they are open', () => {
    const html = draw(createElement(TraceWaterfall, { trace: answer([span('a', undefined, 0, 100, { attributes: { k: 'v' } })]), cluster: 'k', openSpanId: 'a' }))
    expect(html).toContain('data-testid="trace-section-span"')
    expect(html).toContain('data-testid="trace-section-attributes"')
    expect(html).toMatch(/aria-expanded="true" aria-controls="[^"]*-attrs"/)
  })
})

describe('saved span filters a word search cannot hold', () => {
  it('are named above the rows, and no line shows without one', () => {
    const trace = answer([span('a', undefined, 0, 100)])
    const html = draw(createElement(TraceWaterfall, { trace, cluster: 'k', start: { notApplied: ['serviceName != api'] } }))
    expect(html).toContain('data-testid="trace-filters-not-applied"')
    expect(html).toContain('serviceName != api')
    expect(draw(createElement(TraceWaterfall, { trace, cluster: 'k' }))).not.toContain('trace-filters-not-applied')
  })
})
