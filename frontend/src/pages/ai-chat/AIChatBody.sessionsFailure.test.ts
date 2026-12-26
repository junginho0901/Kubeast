import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { api } from '@/services/api'
import ConfirmProvider from '@/components/ConfirmProvider'
import { AIChatBody } from './AIChatBody'

// The chat screen hands the sidebar why its history could not be read, and its Retry reads again.

const sidebar: { refetch?: () => void } = {}
vi.mock('./SessionSidebar', async (importOriginal) => {
  const real = await importOriginal<typeof import('./SessionSidebar')>()
  return {
    SessionSidebar: (props: Parameters<typeof real.SessionSidebar>[0]) => {
      sidebar.refetch = props.refetchSessions
      return createElement(real.SessionSidebar, props)
    },
  }
})
vi.mock('./ChatMain', () => ({ ChatMain: () => null }))
vi.mock('./ChatColumns', () => ({ ChatColumns: ({ sidebar: side }: { sidebar: unknown }) => side }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('./AIChatContext', () => {
  const none = () => {}
  const state: Record<string, unknown> = {
    selectedSessionId: null, viewSessionId: null, messages: [], input: '', stoppedSessionId: null, isMultiSelectMode: false,
    selectedSessionIds: new Set<string>(), lastLoadedSessionId: null, pendingFinalSyncSessionId: null, pinnedSessions: {},
  }
  return { useAIChat: () => new Proxy(state, { get: (t, k: string) => (k in t ? t[k] : none) }) }
})

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

describe('the chat screen with a history it could not read', () => {
  it('says why in the sidebar, and Retry reads the list again', async () => {
    const read = vi.spyOn(api, 'getSessions').mockResolvedValue([])
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    const q = qc.getQueryCache().build(qc, { queryKey: ['sessions', 'c1'] })
    q.setState({ ...q.state, status: 'error', error: { response: { status: 500, data: { detail: 'store down' } } } as unknown as Error, errorUpdatedAt: 1, errorUpdateCount: 1 })
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ConfirmProvider, null, createElement(AIChatBody)))))
    expect(html).toContain('data-testid="session-list-failed"')
    expect(html).toContain('store down')
    sidebar.refetch?.()
    await vi.waitFor(() => expect(read).toHaveBeenCalled())
  })
})
