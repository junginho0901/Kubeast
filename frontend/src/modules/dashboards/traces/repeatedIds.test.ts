import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TraceWaterfall from './TraceWaterfall'
import { traceLayer } from './traceLayer'
import { traceQuality } from './quality'
import { repeatedIds, type TraceAnswer, type TraceSpan } from './traceModel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const span = (id: string, i: number): TraceSpan => ({ spanId: id, name: `n${i}`, service: 's', start: new Date(Date.parse('2026-01-01T00:00:00Z') + i).toISOString(), durationMs: 5 })
const trace = (spans: TraceSpan[], over: Partial<TraceAnswer> = {}): TraceAnswer => ({ traceId: 'ab12', spans, total: spans.length, hidden: 0, errors: 0, truncated: false, ...over })
const draw = (t: TraceAnswer) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(TraceWaterfall, { trace: t, cluster: 'k', maxSpans: 2000 })))

describe('spans that repeat an ID', () => {
  it('are counted from a file reader\'s count and from the spans a store answered', () => {
    expect(repeatedIds(trace([span('a', 0), span('b', 1)]))).toBe(0)
    expect(repeatedIds(trace([span('a', 0)], { duplicateIds: 2 }))).toBe(2)
    expect(repeatedIds(trace([span('a', 0), span('a', 1), span('b', 2)]))).toBe(1)
  })

  it('are said on the screen and to the chat, for a file and for a store read alike, and not said when there are none', () => {
    const file = trace([span('a', 0)], { source: 'file', duplicateIds: 2 })
    const store = trace([span('a', 0), span('a', 1)])
    expect(draw(file)).toContain('data-testid="trace-duplicate-ids"')
    expect(draw(file)).toContain('2 spans repeat the ID')
    expect(draw(store)).toContain('1 span repeats the ID')
    expect(draw(trace([span('a', 0)]))).not.toContain('trace-duplicate-ids')
    expect(traceLayer({ cluster: 'k', traceId: 'ab12', state: 'shown', trace: file }).data).toMatchObject({ spans_with_repeated_id: 2 })
    expect(traceLayer({ cluster: 'k', traceId: 'ab12', state: 'shown', trace: trace([span('a', 0)]) }).data).not.toHaveProperty('spans_with_repeated_id', expect.anything())
    expect(traceQuality(file).counts.duplicateIds).toBe(2)
  })
})
