import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import en from './locales/en.json'

// The small notices a dashboard's parts show for a failed read are told inside the screen's layer: the store keeps them
// by key, and a part that fails puts its reason there and takes it back when it goes.

vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: 'on', namespaceLimited: false } }) }))
vi.mock('@/utils/obsSources', () => ({ cardinalityOffered: () => true }))
vi.mock('./strings', () => ({}))
vi.mock('@/services/api/client', () => ({
  client: { get: async () => { throw Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'tsdb down' } } }) } },
}))

import { mount, type Mounted } from './renderTest'
import Cardinality from './Cardinality'
import { NoticeContext, createNoticeStore } from './screenNotices'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { dashboards: (en as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})
let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

describe('the notice store', () => {
  it('keeps a notice by key, tells listeners once for an equal one, and drops it when taken back', () => {
    const s = createNoticeStore()
    const seen = vi.fn()
    s.subscribe(seen)
    s.set('a', { failed: { status: 500, reason: 'x' } })
    s.set('a', { failed: { status: 500, reason: 'x' } })
    expect(seen).toHaveBeenCalledTimes(1)
    expect(s.snapshot()).toEqual({ a: { failed: { status: 500, reason: 'x' } } })
    s.set('a', null)
    expect(s.snapshot()).toEqual({})
  })
})

describe('a part whose read failed', () => {
  it('shows the reason and tells it to the screen\'s notices', async () => {
    const store = createNoticeStore()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mounted = await mount(createElement(NoticeContext.Provider, { value: store }, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(Cardinality, { cluster: 'c1' })))))
    await mounted.settle()
    await mounted.click(mounted.find('cardinality-ask'))
    await mounted.settle()
    expect(mounted.text()).toContain('tsdb down')
    expect(store.snapshot()['cardinality:c1']).toEqual({ failed: { status: 502, reason: 'tsdb down' } })
  })
})
