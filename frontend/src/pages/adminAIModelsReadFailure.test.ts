import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { api } from '@/services/api'
import ConfirmProvider from '@/components/ConfirmProvider'
import AdminAIModels from './AdminAIModels'

// A model list that could not be read showed "No models registered", which is not what the install has.

const retry: { press?: () => void } = {}
vi.mock('@/components/ui/ResultSection', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/components/ui/ResultSection')>()
  return {
    ResultSection: (props: Parameters<typeof real.ResultSection>[0]) => {
      const action = props.action as { props?: { onClick?: () => void } } | undefined
      if (action?.props?.onClick) retry.press = action.props.onClick
      return createElement(real.ResultSection, props)
    },
  }
})
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/useProviderAvailability', () => ({ useProviderAvailability: () => ({}) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

function draw(seed: (qc: QueryClient) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  seed(qc)
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n },
    createElement(QueryClientProvider, { client: qc }, createElement(ConfirmProvider, null, createElement(AdminAIModels))))))
}

describe('the model list that could not be read', () => {
  it('says why, not that no model is registered', () => {
    const html = draw((qc) => {
      const q = qc.getQueryCache().build(qc, { queryKey: ['model-configs'] })
      q.setState({ ...q.state, status: 'error', error: { response: { status: 500, data: { detail: 'database down' } } } as unknown as Error, errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).toContain('data-testid="ai-model-list-failed"')
    expect(html).toContain('database down')
    expect(html).not.toContain('No models registered')
  })

  it('reads again on Retry', async () => {
    const read = vi.spyOn(api, 'listModelConfigs').mockResolvedValue([])
    draw((qc) => {
      const q = qc.getQueryCache().build(qc, { queryKey: ['model-configs'] })
      q.setState({ ...q.state, status: 'error', error: new Error('down'), errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    retry.press?.()
    await vi.waitFor(() => expect(read).toHaveBeenCalled())
  })

  it('keeps the list it holds when a read again fails', () => {
    const html = draw((qc) => {
      qc.setQueryData(['model-configs'], [{ id: 1, name: 'held', provider: 'openai', model: 'm', enabled: true, is_default: false }])
      const q = qc.getQueryCache().find({ queryKey: ['model-configs'] })!
      q.setState({ ...q.state, status: 'error', error: new Error('down'), errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).toContain('data-testid="ai-model-list"')
    expect(html).not.toContain('data-testid="ai-model-list-failed"')
  })

  it('says none is registered when the read answered empty', () => {
    expect(draw((qc) => qc.setQueryData(['model-configs'], []))).toContain('No models registered')
  })
})
