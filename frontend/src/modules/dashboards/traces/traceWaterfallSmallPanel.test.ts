import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TraceWaterfall from './TraceWaterfall'
import type { TraceAnswer } from './traceModel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const trace: TraceAnswer = { traceId: 'ab12', spans: [{ spanId: 'a', name: 'op', service: 'svc', start: '2026-01-01T00:00:00Z', durationMs: 5 }], total: 1, hidden: 0, errors: 0, truncated: false }
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))
// the class of the tag that carries the test id, whichever of the two attributes is written first
const classOf = (html: string, testId: string) => /class="([^"]*)"/.exec(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? '')?.[1] ?? ''

describe('a waterfall in a small panel keeps its rows reachable under an open pane', () => {
  const opened = () => draw(createElement(TraceWaterfall, { trace, cluster: 'k', openSpanId: 'a' }))
  it('holds the pane to part of the panel and the row list above a minimum height', () => {
    const html = opened()
    expect(classOf(html, 'trace-span-pane')).toContain('max-h-[45%]')
    expect(classOf(html, 'trace-span-pane')).toContain('shrink-0')
    expect(classOf(html, 'trace-spans')).toContain('min-h-16')
    expect(classOf(html, 'trace-waterfall')).toContain('overflow-y-auto')
  })
  it('has a close button in the pane that is not drawn while no pane is open', () => {
    expect(opened()).toContain('data-testid="trace-span-close"')
    expect(draw(createElement(TraceWaterfall, { trace, cluster: 'k' }))).not.toContain('trace-span-close')
  })
  it('names the span the close button closes, its visible text staying Close', () => {
    const html = opened()
    expect(html).toMatch(/aria-label="Close span op"[^>]*data-testid="trace-span-close"|data-testid="trace-span-close"[^>]*aria-label="Close span op"/)
    expect(/data-testid="trace-span-close"[^>]*>Close<\/button>/.test(html)).toBe(true)
  })
})
