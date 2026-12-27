import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '../i18n/locales/en.json'
import ko from '../i18n/locales/ko.json'
import { RefreshFailure } from '@/components/RefreshFailure'
import { addressRead, readFailure } from './useRefresh'

// the shared notices tell the floating chat; this test reads the screen
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
const at = new Date('2026-11-10T05:00:07Z')

describe("a page's Refresh", () => {
  it("keeps why the read failed — the server's reason — and when", async () => {
    const refused = { response: { status: 503, data: { detail: 'k8s-service unreachable' } }, message: 'Request failed with status code 503' }
    expect(await readFailure(() => Promise.reject(refused), () => at)).toEqual({ reason: 'k8s-service unreachable', at: '2026-11-10T05:00:07.000Z' })
    expect(await readFailure(() => Promise.reject(new Error('Network Error')), () => at)).toEqual({ reason: 'Network Error', at: '2026-11-10T05:00:07.000Z' })
  })

  it('is nothing when the read worked', async () => {
    expect(await readFailure(() => Promise.resolve([1, 2]), () => at)).toBeNull()
  })

  it('says under the header when it failed and why', () => {
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(RefreshFailure, { failure: { reason: 'k8s-service unreachable', at: at.toISOString() } })))
    expect(html).toMatch(/Refresh failed at 2026-11-10 \d{2}:00:07: k8s-service unreachable</)
    expect(html).toContain('role="alert"')
    expect(renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(RefreshFailure, { failure: null })))).toBe('')
  })
})

describe('addressRead', () => {
  it('leaves out the parameters that read nothing again, and keeps the rest', () => {
    const at = (search: string) => addressRead('/infra-map', search, ['selected'])
    expect(at('?cluster=a&selected=Pod%2Fx')).toBe(at('?cluster=a'))
    expect(at('?cluster=a&namespace=x')).not.toBe(at('?cluster=a'))
    expect(at('?cluster=b')).not.toBe(at('?cluster=a'))
    expect(addressRead('/pods', '?a=1&b=2')).toBe('/pods?a=1&b=2')
  })
})
