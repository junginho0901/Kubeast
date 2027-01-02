import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { api, type PodPage } from '@/services/api'
import { readPodPageSince } from '@/services/podPageRead'

// Rows the server's watch has stopped keeping up say when they were read, on the Pods page and to the floating chat, and
// a poll answered "unchanged" brings that time to the rows on hand and takes it off again.

const told = vi.hoisted(() => [] as unknown[])

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (snapshot: unknown) => { told.push(snapshot) } }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))

import Pods from './Pods'

const i18n = { en: i18next.createInstance(), ko: i18next.createInstance() }
beforeAll(async () => {
  await i18n.en.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  await i18n.ko.use(initReactI18next).init({ lng: 'ko', resources: { ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

const READ_AT = '2027-01-02T03:04:05Z'

const answer = (readAt?: string): PodPage => ({
  items: [{ name: 'web-0', namespace: 'shop', status: 'Running', phase: 'Running', ready: '1/1', restart_count: 0, node_name: 'node-1', pod_ip: '10.0.0.1', created_at: '2026-11-14T00:00:00Z' }],
  total: 1,
  stats: { total: 1, ready: 1, not_ready: 0, pending: 0, terminating: 0, error: 0, restarted: 0, completed: 0, top_reasons: [] },
  revision: 'r1',
  source: 'index',
  ...(readAt ? { read_at: readAt } : {}),
})

function podsPage(lng: 'en' | 'ko', cached: PodPage) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['workloads', 'pods-page', { offset: 0, limit: 50 }], cached)
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(QueryClientProvider, { client },
      createElement(I18nextProvider, { i18n: i18n[lng] }, createElement(Pods)))))
}

describe('rows no watch keeps up', () => {
  it('say when they were read, in English and Korean', () => {
    for (const [lng, words] of [['en', 'Updates from the cluster have stopped'], ['ko', '클러스터의 갱신이 멈춰']] as const) {
      told.length = 0
      const html = podsPage(lng, answer(READ_AT))
      expect(html).toContain('data-testid="pods-read-at"')
      expect(html).toContain(words)
      expect(JSON.stringify(told)).toContain(words)
      expect(JSON.stringify(told)).toContain(READ_AT)
    }
  })

  it('say nothing while they are kept up', () => {
    expect(podsPage('en', answer())).not.toContain('pods-read-at')
  })

  it('take the time of an unchanged answer and let it go with the next', async () => {
    const client = new QueryClient()
    const key = ['pods']
    client.setQueryData(key, answer())
    const unchanged = (readAt?: string): PodPage => ({ ...answer(readAt), items: [], unchanged: true })
    const poll = vi.spyOn(api, 'getPodPage')
    poll.mockResolvedValue(unchanged(READ_AT))
    const stale = await readPodPageSince(client, key, { offset: 0, limit: 50 })
    expect([stale.read_at, stale.items.length]).toEqual([READ_AT, 1])
    client.setQueryData(key, stale)
    expect(await readPodPageSince(client, key, { offset: 0, limit: 50 })).toBe(client.getQueryData(key))
    poll.mockResolvedValue(unchanged())
    const again = await readPodPageSince(client, key, { offset: 0, limit: 50 })
    expect([again.read_at, again.items.length]).toEqual([undefined, 1])
    poll.mockRestore()
  })
})
