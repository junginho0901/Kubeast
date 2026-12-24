import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import Timeline from './Timeline'

// A list that could not be read, or the cluster refused, is told to the floating chat as the page says it.

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

function open(status: number, detail: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [{ name: 'shop' }])
  const key = ['timeline', '*', 24, 'all']
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status, data: { detail } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(Timeline))))
  return { html, layer: layers[layers.length - 1] }
}

describe('Change History read failure layer', () => {
  it('a failed read says failed with its reason', () => {
    const { html, layer } = open(500, 'events timed out')
    expect(html).toContain('timeline-read-error')
    expect(layer?.summary).toContain('Could not read the list: events timed out')
    expect(layer?.data).toMatchObject({ failed: { status: 500, reason: 'events timed out' } })
  })

  it('a refusal says refused with the reason', () => {
    const { html, layer } = open(403, 'events is forbidden')
    expect(html).toContain('timeline-forbidden')
    expect(layer?.summary).toContain('permission to view')
    expect(layer?.data).toMatchObject({ refused: 'events is forbidden' })
  })
})
