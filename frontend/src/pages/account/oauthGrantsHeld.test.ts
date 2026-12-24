import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import OAuthGrantsSection from './OAuthGrantsSection'

// The signed-in agents list: a first read that failed says so; a read again that fails keeps the list and says so in a line.

vi.stubGlobal('window', { location: { origin: 'https://k.test' } })
vi.mock('./accountReady', () => ({ useMCPConfig: () => ({ query: { data: { oauth: true, path: '/mcp' } } }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
const i18n = i18next.createInstance()
beforeAll(async () => { await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } }) })

const KEY = ['oauth', 'grants']
const draw = (held: boolean, status = 502) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  if (held) qc.setQueryData(KEY, [{ id: 'g1', client_name: 'agent', revoked_at: null, expires_at: new Date(Date.now() + 3600_000).toISOString(), created_at: new Date().toISOString() }])
  const q = qc.getQueryCache().build(qc, { queryKey: KEY })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status, data: { detail: 'down' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(OAuthGrantsSection)))))
}

describe('OAuth grants read failure', () => {
  it('a first read that failed says so', () => {
    expect(draw(false)).toContain('oauth-grants-failed')
  })
  it('a read again that failed keeps the list with a failure line', () => {
    const html = draw(true)
    expect(html).not.toContain('oauth-grants-failed')
    expect(html).toContain('oauth-grants-list')
    expect(html).toContain('refresh-failed')
  })
  it('a read again the cluster now refuses takes the list down', () => {
    const html = draw(true, 403)
    expect(html).toContain('oauth-grants-failed')
    expect(html).not.toContain('oauth-grants-list')
  })
})
