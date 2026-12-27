import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import IncidentList from './IncidentList'
import SilenceList from './SilenceList'

// The Silences and Incidents tabs: a failed read says why on the screen and to the floating chat in the same words, and a
// failed refresh that leaves the rows on screen keeps them and says so on both.

const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { told.layers.push(input ?? null) } }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const failure = (status: number, detail: string) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } })
const SILENCES: QueryKey = ['alert-inbox', 'silences', 'self']
const INCIDENTS: QueryKey = ['alert-inbox', 'incidents', 'self']

function draw(key: QueryKey, data: unknown, err: Error, tab: 'silence' | 'incident') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } })
  if (data !== undefined) qc.setQueryData(key, data)
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, status: 'error', error: err, errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
  told.layers.length = 0
  const body = tab === 'silence' ? createElement(SilenceList, { canExpire: false }) : createElement(IncidentList, { cluster: 'self', onOpenAlert: () => {} })
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, body)))
  return { html, layer: told.layers.at(-1) as { summary: string; data: Record<string, unknown> } | null }
}

describe('the Silences tab', () => {
  it('with no answer says why the store did not answer, on screen and to the chat', () => {
    const { html, layer } = draw(SILENCES, undefined, failure(502, 'store down'), 'silence')
    expect(html).toContain('The alert store did not answer: store down')
    expect(layer?.data).toMatchObject({ cluster: 'self', failed: { status: 502, reason: 'store down' } })
    expect(html).toContain('data-testid="silence-failed"')
    expect(layer?.summary).toContain('the alert store did not answer')
  })
  it('refused by Kubeast (403) says it was refused, not that the store failed, on screen and to the chat', () => {
    const { html, layer } = draw(SILENCES, undefined, failure(403, 'alerts cover the whole cluster'), 'silence')
    expect(html).toContain('data-testid="silence-refused"')
    expect(html).toContain('Kubeast does not show the silences to you')
    expect(html).not.toContain('The alert store did not answer')
    expect(layer?.summary).toContain('Kubeast refused the read')
  })
  it('after an answer keeps the rows, shows the failed refresh and tells it beside them', () => {
    const rows = [{ id: 's1', state: 'active', scope: 'cluster', matchers: ['a="b"'], createdBy: 'me', startsAt: '2026-11-13T00:00:00Z', endsAt: '2026-11-14T00:00:00Z' }]
    const { html, layer } = draw(SILENCES, rows, failure(500, 'again'), 'silence')
    expect(html).toContain('data-testid="silence-row-s1"')
    expect(html).toContain('data-testid="silence-refresh-failed"')
    expect(layer?.data).toMatchObject({ refresh_failed: { status: 500, reason: 'again' } })
  })
})

describe('the Incidents tab', () => {
  it('with no answer tells the failure the empty row shows', () => {
    const { html, layer } = draw(INCIDENTS, undefined, failure(403, 'not yours'), 'incident')
    expect(html).toContain('not yours')
    expect(layer?.data).toMatchObject({ cluster: 'self', refused: 'not yours' })
  })
  it('after an answer keeps the incidents and tells the failed refresh', () => {
    const { html, layer } = draw(INCIDENTS, { items: [], total: 0 }, failure(500, 'again'), 'incident')
    expect(html).toContain('data-testid="incident-refresh-failed"')
    expect(layer?.data).toMatchObject({ refresh_failed: { reason: 'again' } })
  })
})
