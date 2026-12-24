import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import Timeline from './Timeline'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useAdaptiveRowsPerPage', () => ({ useAdaptiveRowsPerPage: () => 25 }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { timelineDiff: { enabled: true } } }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const rollout = (revision: number) => ({ kind: 'Deployment', name: 'web', namespace: 'app', revision, change_cause: null, created_at: '2026-12-01T00:00:00Z', images: ['web:1'], replicas: 1 })
const rows = (revisions: number[]) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [])
  qc.setQueryData(['timeline', '*', 24, 'all'], {
    events: [], rollout_history: revisions.map(rollout),
    summary: { total_events: 0, normal_count: 0, warning_count: 0, time_range: { start: '2026-12-01T00:00:00Z', end: '2026-12-01T01:00:00Z' } },
  })
  const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(Timeline)))))
  return out
}
const toggles = (out: string) => out.split('Revision #').slice(1).map((part) => ({ revision: Number(part.match(/^\d+/)![0]), toggle: part.split('Revision #')[0].includes('rollout-diff-toggle') }))

describe('Change History: the link to the revision before', () => {
  it('is not offered on Revision #1, which has none before it', () => {
    const out = rows([1, 2])
    expect(out).toContain('Revision #1')
    expect(toggles(out).sort((a, b) => a.revision - b.revision)).toEqual([{ revision: 1, toggle: false }, { revision: 2, toggle: true }])
  })
  it('is still offered where an earlier revision may have been dropped, as before', () => {
    expect(toggles(rows([5])).map((r) => r.toggle)).toEqual([true])
  })
})
