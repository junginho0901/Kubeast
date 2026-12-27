import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import Timeline from './Timeline'

// A range longer than Kubernetes keeps events says so beside the events it lists, not only when there are none.

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
const chat = vi.hoisted(() => ({ data: undefined as Record<string, unknown> | undefined }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: { source?: string; data?: Record<string, unknown> } | null) => { if (input?.source === 'base') chat.data = input.data } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const event = { type: 'Normal', reason: 'Started', message: 'm', count: 1, timestamp: new Date().toISOString(), resource: { kind: 'Pod', name: 'p', namespace: 'shop' } }
function draw(events: unknown[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [])
  qc.setQueryData(['timeline', '*', 24, 'all'], { events, rollout_history: [], summary: { total_events: events.length, normal_count: events.length, warning_count: 0, events_shown: events.length, events_matching: events.length } })
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(Timeline))))
}

describe('Change History over a range longer than events are kept', () => {
  it('says older events may be gone while it lists some', () => {
    const html = draw([event])
    expect(html).toContain('data-testid="timeline-events-ttl"')
    expect(html).toContain('~1 hour')
  })

  it('tells the chat the same', () => {
    draw([event])
    expect(chat.data?.older_events).toContain('~1 hour')
  })
})
