import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import Timeline from './Timeline'

// What the Timeline tells the floating chat when its first read was refused or did not answer.

type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useAdaptiveRowsPerPage', () => ({ useAdaptiveRowsPerPage: () => 25 }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const KEY = ['timeline', '*', 24, 'all']
const HELD = {
  events: [{ timestamp: '2026-12-01T00:00:00Z', type: 'Normal', reason: 'Started', message: 'started', source: 'kubelet', resource: { kind: 'Pod', name: 'a', namespace: 'web' }, involved_object: { kind: 'Pod', name: 'a', namespace: 'web' }, count: 1, first_seen: '2026-12-01T00:00:00Z', last_seen: '2026-12-01T00:00:00Z' }],
  rollout_history: [], summary: { total_events: 7, normal_count: 7, warning_count: 0, time_range: { start: '2026-12-01T00:00:00Z', end: '2026-12-01T01:00:00Z' } },
}
const open = (status: number | null, detail = '', held?: unknown) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [])
  if (status === null && held) qc.setQueryData(KEY, held)
  if (status !== null) {
    const q = qc.getQueryCache().build(qc, { queryKey: KEY })
    q.setState({ ...q.state, data: held, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  }
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(Timeline)))))
  return { html, layer: layers[layers.length - 1] }
}

describe('Timeline without a list, told to the floating chat', () => {
  it('says a read that did not answer failed, with its reason', () => {
    const { html, layer } = open(502, 'the cluster did not answer')
    expect(html).toContain('data-testid="timeline-read-error"')
    expect(layer?.data?.failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused read was refused', () => {
    const { html, layer } = open(403, 'forbidden')
    expect(html).toContain('data-testid="timeline-forbidden"')
    expect(layer?.data?.refused).toBe('forbidden')
  })
})

describe('Timeline read again after it was read', () => {
  it('draws no list, cards or counts of its own when the read is refused, whatever was held', () => {
    const { html, layer } = open(403, 'forbidden', HELD)
    expect(html).toContain('data-testid="timeline-forbidden"')
    expect(html).not.toContain('data-testid="timeline-count"')
    expect(html).not.toContain('sm:grid-cols-4')
    expect(layer?.data?.refused).toBe('forbidden')
  })
  it('keeps the list and its numbers when a read that did not answer comes after a good one', () => {
    const { html, layer } = open(502, 'the cluster did not answer', HELD)
    expect(html).toContain('sm:grid-cols-4')
    expect(html).toContain('data-testid="timeline-count"')
    expect(html).toContain('data-testid="refresh-failed"')
    expect(layer?.summary).toContain('events 7')
    expect(layer?.data?.failed).toBeUndefined()
  })
})

describe('Timeline of a grant with namespaces that were not read', () => {
  it('says which are not counted, on the page and to the chat', () => {
    expect(open(null, '', HELD).html).not.toContain('timeline-not-read-in')
    const { html, layer } = open(null, '', { ...HELD, summary: { ...HELD.summary, not_read_in: { events: 'not read in b: forbidden' } } })
    expect(html).toContain('not counted here: events not read in b: forbidden')
    expect(layer?.data?.stats).toMatchObject({ not_read_in: { events: 'not read in b: forbidden' } })
  })
})
