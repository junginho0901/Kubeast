import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { PodPage } from '@/services/api'

// Rows left from before a read of the Pods list that failed say that it failed, on the page and to the floating chat.

const told = vi.hoisted(() => [] as unknown[])

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (snapshot: unknown) => { told.push(snapshot) } }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))

import Pods from './Pods'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const answer: PodPage = {
  items: [{ name: 'web-0', namespace: 'shop', status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'node-1', pod_ip: '10.0.0.1', created_at: '2026-11-14T00:00:00Z' }],
  total: 1,
  stats: { total: 1, ready: 1, not_ready: 0, pending: 0, terminating: 0, error: 0, restarted: 0, completed: 0, top_reasons: [] },
  revision: 'r1',
  source: 'index',
}

function podsPage(failed?: Error) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const key = ['workloads', 'pods-page', { offset: 0, limit: 50 }]
  client.setQueryData(key, answer)
  if (failed) client.getQueryCache().find({ queryKey: key })!.setState({ status: 'error', error: failed, errorUpdatedAt: Date.parse('2027-01-02T03:04:05Z') })
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(QueryClientProvider, { client },
      createElement(I18nextProvider, { i18n }, createElement(Pods)))))
}

describe('rows left from before a failed read', () => {
  it('stay, with why the read failed', () => {
    told.length = 0
    const html = podsPage(new Error('cluster did not answer'))
    expect(html).toContain('web-0')
    expect(html).toContain('data-testid="refresh-failed"')
    expect(html).toContain('cluster did not answer')
    expect(JSON.stringify(told)).toContain('refresh_failed')
    expect(JSON.stringify(told)).toContain('"failed_at":"2027-01-02T03:04:05.000Z"')
  })

  it('say nothing after a read that worked', () => {
    expect(podsPage()).not.toContain('refresh-failed')
  })
})
