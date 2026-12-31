import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { PodPage } from '@/services/api'

// A server that does not filter by several namespaces counts every namespace: the cards say "-", and the chat is told
// no number of them either.

const told = vi.fn()
let html = ''
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: unknown) => told(s) }))
vi.mock('@/hooks/useNamespaceParam', async (original) => ({
  ...(await original<typeof import('@/hooks/useNamespaceParam')>()),
  useNamespaceParam: () => ['shop', () => {}, TWO],
}))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))
const TWO = vi.hoisted(() => ['shop', 'web'])

import Pods from './Pods'

const answer = (filtered: boolean): PodPage => ({
  items: [{ name: 'web-0', namespace: 'shop', status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'node-1', pod_ip: '10.0.0.1', created_at: '2026-11-14T00:00:00Z' }],
  // the old server's total counts every namespace too
  total: 977,
  stats: { total: 977, ready: 970, not_ready: 7, pending: 0, terminating: 0, error: 0, restarted: 0, completed: 0, top_reasons: [{ reason: 'CrashLoopBackOff', count: 7 }] },
  revision: 'r1',
  source: 'index',
  ...(filtered ? { filters: { namespaces: TWO } } : {}),
})

async function chatOf(cached: PodPage) {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['workloads', 'pods-page', { namespace: 'shop', namespaces: 'shop,web', offset: 0, limit: 50 }], cached)
  told.mockClear()
  html = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(Pods)))))
  return told.mock.calls.map(([s]) => s).filter((s) => s?.source === 'base').at(-1) as { summary: string; data: Record<string, unknown> }
}

describe('what the chat is told of Pods the screen did not count', () => {
  it('has no count of other namespaces', async () => {
    const chat = await chatOf(answer(false))
    expect(chat.summary).not.toMatch(/\d/)
    expect(chat.data.stats).toBeUndefined()
    expect(chat.data.stats_not_counted).toEqual(expect.any(String))
    // the server cut neither to the namespaces nor to the application: the rows are of more than what was chosen
    expect(chat.data.stats_not_counted).toContain('the rows and total_count are of more than the choice')
  })

  it('shows no count of the reasons either', async () => {
    await chatOf(answer(false))
    expect(html).not.toContain('CrashLoopBackOff')
    await chatOf(answer(true))
    expect(html).toContain('CrashLoopBackOff')
  })

  it('has the counts when the server filtered', async () => {
    const chat = await chatOf(answer(true))
    expect(chat.summary).toBe('shop, web Pod: 977 (Ready 970, Not Ready 7)')
    expect(chat.data.stats).toMatchObject({ total: 977 })
  })
})
