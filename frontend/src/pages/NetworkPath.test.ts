import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

// The Network Path address opens only while the chart switch is on, as the menu entry does.
const features = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => features.state }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/services/api', () => ({ api: {} }))
import NetworkPath from './NetworkPath'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const html = () =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/cluster/network-path'] }, createElement(NetworkPath)))))

describe('the Network Path address', () => {
  it('is NotFound while the switch is off', () => {
    features.state = { isPending: false, isPlaceholderData: false, data: { prometheus: { enabled: true } } }
    const out = html()
    expect(out).toContain('data-testid="not-found"')
    expect(out).not.toContain('network-path-page')
  })
  it('is NotFound when the answer names no feature', () => {
    features.state = { isPending: false, isPlaceholderData: false, data: undefined }
    expect(html()).toContain('data-testid="not-found"')
  })
  it('shows the loading line, not NotFound, until the features have answered', () => {
    features.state = { isPending: false, isPlaceholderData: true, data: { prometheus: { enabled: true } } }
    const out = html()
    expect(out).toContain('data-testid="route-loading"')
    expect(out).not.toContain('not-found')
  })
  it('keeps the screen when a later read of the features fails after good values were held', () => {
    features.state = { isPending: false, isPlaceholderData: false, isError: true, error: new Error('Network Error'), data: { networkPath: { enabled: true } } }
    const out = html()
    expect(out).toContain('data-testid="network-path-page"')
    expect(out).not.toContain('path-features-error')
  })
  it('says a failed read of the features failed, not that there is no screen', () => {
    features.state = { isPending: false, isPlaceholderData: false, isError: true, error: new Error('Network Error'), data: undefined }
    const out = html()
    expect(out).toContain('data-testid="path-features-error"')
    expect(out).toContain('Network Error')
    expect(out).not.toContain('not-found')
  })
  it('opens while the switch is on', () => {
    features.state = { isPending: false, isPlaceholderData: false, data: { networkPath: { enabled: true } } }
    const out = html()
    expect(out).toContain('data-testid="network-path-page"')
    expect(out).not.toContain('not-found')
  })
})

describe('the Network Path screen frame', () => {
  const open = () => {
    features.state = { isPending: false, isPlaceholderData: false, data: { networkPath: { enabled: true } } }
    return html()
  }
  it('draws the Trace button as the other screens draw their main button, and dims it while it cannot be pressed', () => {
    const button = open().match(/<button[^>]*data-testid="path-trace"[^>]*>/)![0]
    expect(button).toMatch(/class="btn btn-primary[ "]/)
    expect(button).toContain('disabled:opacity-50')
    expect(button).toContain('disabled=""')
  })
  it('has the page title the other screens have and no padding of its own inside the screen frame', () => {
    const out = open()
    expect(out).toMatch(/<div class="page-head[^"]*"><div[^>]*><h1 class="text-3xl font-semibold text-ink[^"]*">/)
    expect(out).not.toMatch(/data-testid="network-path-page"[^>]*class="[^"]*\bp-6\b|class="[^"]*\bp-6\b[^"]*" data-testid="network-path-page"/)
  })
  it('gives the Sender pods field a row of its own, so its example is not cut', () => {
    expect(open()).toMatch(/<label class="[^"]*md:col-span-4[^"]*"><span[^>]*>Sender pods \(optional\)<\/span><input[^>]*data-testid="path-from"/)
  })
})
