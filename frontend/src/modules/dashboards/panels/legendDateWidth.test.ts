import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { formatValue } from '@/utils/valueFormat'
import { addDashboardsStrings } from '../strings'
import TimeseriesPanel from './TimeseriesPanel'
import { legendValueChars } from './timeseries'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

// 2026-12-28 22:58:30 +09:00, a two digit hour in US form too
const AT = Date.UTC(2026, 11, 28, 13, 58, 30)
const columns = (unit: string, value: number) => {
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], fieldDefaults: { unit, zone: 'Asia/Seoul' }, options: { legend: { displayMode: 'table', placement: 'right', calcs: ['lastNotNull'] } } }
  const props = { panel, title: 'x', result: { frames: [{ refId: 'A', name: 'm', labels: {}, times: [1, 2], values: [value, value] }], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 4000 }
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TimeseriesPanel, props as never)))))
  return [...html.matchAll(/width:calc\((\d+)ch \+ 0\.5rem\)/g)].map((m) => Number(m[1]))
}

describe('the width of a legend value column', () => {
  it('holds every date written here whole, the longest one with its offset', () => {
    for (const unit of ['dateTimeAsIso', 'dateTimeAsUS', 'dateTimeAsLocal', 'dateTimeAsSystem', 'time:YYYY-MM-DD HH:mm:ss Z']) {
      const text = formatValue(AT, unit, null, { zone: 'Asia/Seoul' }).text
      expect(legendValueChars(4, [{ chars: text.length, date: true }]), text).toBe(text.length)
      expect(columns(unit, AT), text).toEqual([text.length])
    }
    expect(formatValue(AT, 'time:YYYY-MM-DD HH:mm:ss Z', null, { zone: 'Asia/Seoul' }).text).toHaveLength(26)
  })

  it('stays at 14 characters for a unit that is no date', () => {
    expect(legendValueChars(4, [{ chars: 30, date: false }])).toBe(14)
    expect(legendValueChars(30, [{ chars: 3, date: true }])).toBe(14)
    expect(legendValueChars(4, [{ chars: 3, date: false }])).toBe(7)
    expect(columns('suffix: requests every second', 5)).toEqual([14])
  })
})
