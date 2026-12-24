import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from './locales/en.json'

// The heaviest names made from part of the store say so above their totals.

vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: 'on', namespaceLimited: false } }) }))
vi.mock('@/utils/obsSources', () => ({ cardinalityOffered: () => true }))
vi.mock('./strings', () => ({}))
vi.mock('@/services/api/client', () => ({
  client: { get: async () => ({ data: { available: true, status: { series: 1, label_pairs: 1, series_by_metric: [], values_by_label: [], memory_by_label: [], partial: true } } }) },
}))

import { mount } from './renderTest'
import Cardinality from './Cardinality'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { dashboards: (en as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})

describe('a partial tsdb status', () => {
  it('says the numbers may be low', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(Cardinality, { cluster: 'c1' }))))
    await mounted.settle()
    await mounted.click(mounted.find('cardinality-ask'))
    await mounted.settle()
    expect(mounted.text()).toContain('The store answered only in part')
    await mounted.unmount()
  })
})
