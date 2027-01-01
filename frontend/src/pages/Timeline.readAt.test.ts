import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { TimelineResult } from '@/services/api'
import { formatTime } from '@/utils/time'
import Timeline from './Timeline'

// An answer from a kept read says when it was read, on the page and to the floating chat; one without says nothing.

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
type Layer = { source?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

function open(readAt?: string, notReadIn?: { events?: string }, more?: Partial<TimelineResult['summary']>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [{ name: 'shop' }])
  const data: TimelineResult = {
    events: [],
    rollout_history: [],
    summary: { total_events: 0, normal_count: 0, warning_count: 0, time_range: { start: '', end: '' }, read_at: readAt, not_read_in: notReadIn, ...more },
  }
  qc.setQueryData(['timeline', '*', 24, 'all'], data)
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(Timeline))))
  return { html, layer: layers[layers.length - 1] }
}

describe('Change History read time', () => {
  it('says when a kept read was made', () => {
    const { html, layer } = open('2026-12-25T07:31:05Z')
    expect(html).toContain('timeline-read-at')
    expect(html).toContain(`Read at ${formatTime('2026-12-25T07:31:05Z')}.`)
    expect(layer?.data?.stats).toMatchObject({ read_at: '2026-12-25T07:31:05Z' })
  })

  it('says nothing without one', () => {
    expect(open().html).not.toContain('timeline-read-at')
    expect(open().html).not.toContain('timeline-not-read-in')
  })

  it('says the cluster cannot be reached, with the rollouts line beside it', () => {
    const { html, layer } = open('2026-12-25T07:31:05Z', undefined, { newer_not_ready: true, cluster_unreachable: true, rollouts_error: 'not held' })
    expect(html).toContain('The cluster cannot be reached now')
    expect(html).not.toContain('A newer list is not ready')
    expect(html).toContain('timeline-rollouts-error')
    expect(layer?.data?.stats).toMatchObject({ cluster_unreachable: true })
  })

  it('says which namespaces of a limited grant are not counted, on the page and to the chat', () => {
    const { html, layer } = open(undefined, { events: 'not read in b: forbidden' })
    expect(html).toContain('not counted here: events not read in b: forbidden')
    expect(layer?.data?.stats).toMatchObject({ not_read_in: { events: 'not read in b: forbidden' } })
  })
})
