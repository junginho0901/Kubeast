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
const draw = (t: TraceAnswer) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(TraceWaterfall, { trace: t, cluster: 'k' })))

describe('a trace the store marked partial', () => {
  it('says so under the waterfall, and says nothing of a whole one', () => {
    expect(draw({ ...trace, partial: true })).toContain('The trace store answered that it holds back part of this trace.')
    expect(draw(trace)).not.toContain('trace-partial')
  })
})
