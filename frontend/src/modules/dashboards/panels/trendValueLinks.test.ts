import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
const told: string[] = []
vi.mock('./dataLinks', async (actual) => {
  const real = await actual<typeof import('./dataLinks')>()
  return { ...real, seriesLinkRow: (...args: Parameters<typeof real.seriesLinkRow>) => { told.push(args[2]); return real.seriesLinkRow(...args) } }
})

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import TrendPanel from './TrendPanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

describe('a trend panel’s data links', () => {
  it('are given the value in its unit, not the text its mapping shows', () => {
    const panel = {
      kind: 'trend', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { legend: { displayMode: 'table', calcs: ['lastNotNull'] } },
      fieldDefaults: { unit: 'bytes', decimals: 1, mappings: [{ type: 'value', options: { '1': { text: 'Ready' } } }], links: [{ title: 'Open', url: 'https://example.com/d?v=${__value.text}' }] },
    }
    const frame = (name: string) => ({ refId: 'A', name, labels: { pod: name }, times: [1, 2], values: [1, 1] })
    const props = { panel, title: 'x', result: { frames: [frame('x'), frame('a')], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 4000, cluster: 'c1', rowEnv: { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] } }
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(TrendPanel, props as never)))))
    // the legend reads the mapping
    expect(html).toContain('Ready')
    expect(told).not.toEqual([])
    expect(new Set(told)).toEqual(new Set(['1.0 B']))
  })
})
