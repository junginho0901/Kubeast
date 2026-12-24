import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

// A refused read of the Alerts inbox shows its notice, and the floating chat is told the same: the notice's words and
// the server's reason, never a count of a list it did not read.

const read = vi.hoisted(() => ({ keys: [] as QueryKey[], layers: [] as unknown[] }))
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const real = await importOriginal<typeof import('@tanstack/react-query')>()
  return { ...real, useQuery: (options: any, client?: never) => (read.keys.push(options.queryKey), real.useQuery(options, client)) }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { read.layers.push(input ?? null) } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: true }, prometheus: { enabled: false } }, isPlaceholderData: false }),
}))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))

import AlertInbox from './AlertInbox'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

// the page's own layer is the first one a render registers: AlertInbox calls useAIContext before any child renders
const draw = (qc: QueryClient) => {
  read.layers.length = 0
  const html = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(AlertInbox)))))
  return { html, page: read.layers[0], layers: [...read.layers] }
}

const listKey = () => {
  read.keys.length = 0
  draw(new QueryClient())
  const key = read.keys.find((k) => k[0] === 'alert-inbox' && k[1] === 'list')
  expect(key, 'the list read').toBeDefined()
  return key!
}

const REASON = 'alerts are for readers of the whole cluster'
const failure = (status: number, detail: string) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } })

// a read that failed is not started again on mount (retryOnMount), so the render shows the page once that read came back
const client = () => new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })

const failedRead = (qc: QueryClient, key: QueryKey, err: Error) => {
  const query = qc.getQueryCache().build(qc, { queryKey: key })
  query.setState({ ...query.state, status: 'error', error: err, errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
}

const counts = { firing: 1, stale: 0, resolved: 2 }
const answer = (key: QueryKey) => ({ items: [], total: 3, counts, stale_hours: 24, severities: [], filter: key[3], page: 1 })

describe('a refused read of the Alerts inbox', () => {
  it('with no answer before it, is told in the notice\'s words with the reason and no count', () => {
    const qc = client()
    failedRead(qc, listKey(), failure(403, REASON))
    const { html, page } = draw(qc)
    expect(html).toContain('data-testid="alert-inbox-forbidden"')
    expect(page).toEqual({ summary: en.alertInbox.forbidden, data: { cluster: 'self', refused: REASON } })
  })

  it('after an answer, keeps that answer\'s counts and adds the refusal', () => {
    const key = listKey()
    const qc = client()
    qc.setQueryData(key, answer(key))
    failedRead(qc, key, failure(403, REASON))
    const { html, page } = draw(qc)
    expect(html).toContain('data-testid="alert-inbox-forbidden"')
    const data = (page as { data: Record<string, unknown> }).data
    expect(data.refused).toBe(REASON)
    expect(data.counts).toEqual(counts)
  })
})

describe('a read of the Alerts inbox that is not refused', () => {
  it('failing with no answer before it, tells the failure and the store notices the page shows beside it', () => {
    const qc = client()
    failedRead(qc, listKey(), failure(500, 'store down'))
    const { html, page, layers } = draw(qc)
    expect(html).not.toContain('data-testid="alert-inbox-forbidden"')
    expect(page).toMatchObject({ data: { cluster: 'self', failed: { status: 500, reason: 'store down' } } })
    expect((page as { data: Record<string, unknown> }).data.refused).toBeUndefined()
    expect(layers).toContainEqual(expect.objectContaining({ source: 'TableEmptyRow', data: expect.objectContaining({ notice: 'list_failed', reason: 'store down' }) }))
  })

  it('refused or failed, carries the store read that failed as the page shows it', () => {
    for (const [status, field] of [[403, 'refused'], [500, 'failed']] as const) {
      const qc = client()
      failedRead(qc, listKey(), failure(status, 'no'))
      const storeKey = read.keys.find((k) => k[0] === 'alert-inbox' && k[1] === 'store')
      if (storeKey) failedRead(qc, storeKey, failure(502, 'alertmanager down'))
      const data = (draw(qc).page as { data: Record<string, unknown> }).data
      expect(Object.keys(data)).toContain(field)
      if (storeKey) expect(data.alert_store_failed).toMatchObject({ reason: 'alertmanager down' })
    }
  })

  it('answered, says no refusal', () => {
    const key = listKey()
    const qc = client()
    qc.setQueryData(key, answer(key))
    const data = (draw(qc).page as { data: Record<string, unknown> }).data
    expect(data.refused).toBeUndefined()
    expect(data.counts).toEqual(counts)
  })
})
