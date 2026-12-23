import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from './locales/en.json'

// A store that names no total: the totals line says unknown, not zero, and the lists still show.

vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: 'on', namespaceLimited: false } }) }))
vi.mock('@/utils/obsSources', () => ({ cardinalityOffered: () => true }))
vi.mock('./strings', () => ({}))
vi.mock('@/services/api/client', () => ({
  client: { get: async () => ({ data: { available: true, status: { series_by_metric: [{ name: 'up', value: 3 }], values_by_label: [], memory_by_label: [] } } }) },
}))

import { mount } from './renderTest'
import Cardinality from './Cardinality'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { dashboards: (en as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})

describe('a tsdb status without totals', () => {
  it('says they are unknown', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(Cardinality, { cluster: 'c1' }))))
    await mounted.settle()
    await mounted.click(mounted.find('cardinality-ask'))
    await mounted.settle()
    expect(mounted.text()).toContain('unknown series, unknown label pairs')
    expect(mounted.text()).toContain('up: 3')
    await mounted.unmount()
  })
})
