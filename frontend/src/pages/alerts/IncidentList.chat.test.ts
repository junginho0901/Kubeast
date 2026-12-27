import { createElement, useId } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { PageContextProvider } from '@/components/PageContextProvider'
import { usePageContext, type PageContextSnapshot } from '@/components/PageContext'
import IncidentList from './IncidentList'
import SilenceList from './SilenceList'

// What reaches the floating chat from the Alerts tabs beside the inbox's own screen data. The page context keeps one
// `base` layer, the first registered, and drops the others: a tab's layer needs its own source to be sent at all. The real
// PageContextProvider and its getSnapshot are used; only the effect that registers a layer runs while rendering, as a
// static render runs no effects.

vi.mock('@/hooks/useAIContext', async () => {
  const { usePageContext } = await import('@/components/PageContext')
  return {
    useAIContext: (input: { source?: string; summary: string; data?: Record<string, unknown> } | null) => {
      const ctx = usePageContext()
      const id = useId()
      if (input) ctx.registerLayer(id, { source: input.source ?? 'base', summary: input.summary, data: input.data })
    },
  }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

// the inbox's own screen data, registered first as `base`
function Inbox() {
  const ctx = usePageContext()
  ctx.registerLayer(useId(), { source: 'base', summary: 'alerts: 4 (firing 3)', data: {} })
  return null
}
let snapshot: PageContextSnapshot | undefined
let drawn = ''
function Take() {
  snapshot = usePageContext().getSnapshot()
  return null
}

const INCIDENT = { id: 'i1', cluster: 'c1', title: 'web is down', state: 'open', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', resolved_at: null, alert_count: 2, suggested_count: 0, top_severity: 'critical', first_at: '2026-12-01T00:00:00Z', last_at: '2026-12-01T00:00:00Z' }

function chatOf(tab: 'incidents' | 'silences', seed: (qc: QueryClient, key: unknown[]) => void): { overlays: string[]; sources: string[] } {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  const key = tab === 'incidents' ? ['alert-inbox', 'incidents', 'c1'] : ['alert-inbox', 'silences', 'c1']
  seed(qc, key)
  const list = tab === 'incidents' ? createElement(IncidentList, { cluster: 'c1', onOpenAlert: () => {} }) : createElement(SilenceList, { canExpire: false })
  drawn = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc },
    createElement(PageContextProvider, null, createElement(Inbox), list, createElement(Take))))))
  return { overlays: snapshot!.overlays.map((o) => o.summary), sources: snapshot!.overlays.map((o) => o.source) }
}
const failWith = (data: unknown, status: number, detail: string) => (qc: QueryClient, key: unknown[]) => {
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, data, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
}

describe('the Incidents tab reaches the floating chat beside the inbox', () => {
  it('sends a list that was read', () => {
    const { overlays, sources } = chatOf('incidents', (qc, key) => qc.setQueryData(key, { items: [INCIDENT], total: 1 }))
    expect(sources).toContain('IncidentList')
    expect(overlays.join('|')).toContain('incidents: 1 open (closed ones not listed)')
    expect(drawn).not.toContain('incident-list-cut')
  })
  it('says how many were not listed when the list stops at its limit, and counts all the open ones', () => {
    const { overlays } = chatOf('incidents', (qc, key) => qc.setQueryData(key, { items: [INCIDENT], total: 230 }))
    expect(overlays.join('|')).toContain('incidents: 230 open, the 1 most recently updated listed')
    expect(drawn).toContain('data-testid="incident-list-cut"')
    expect(drawn).toContain('Only the 1 most recently updated of 230 incidents are listed.')
  })
  it('sends a first read that failed', () => {
    const { overlays } = chatOf('incidents', failWith(undefined, 502, 'the store did not answer'))
    expect(overlays.join('|')).toContain('incidents: could not be read')
  })
  it('sends the failure, not a count of none, when a list read as empty fails to be read again', () => {
    const { overlays } = chatOf('incidents', failWith({ items: [], total: 0 }, 502, 'the store did not answer'))
    expect(overlays.join('|')).toContain('could not be made')
    expect(overlays.join('|')).not.toContain('incidents: 0 open')
  })
})

describe('the Silences tab, read as empty and then not read', () => {
  it('sends the failure, not a count of none', () => {
    const { overlays } = chatOf('silences', failWith([], 502, 'the store did not answer'))
    expect(overlays.join('|')).toContain('could not be made')
    expect(overlays.join('|')).not.toContain(': 0 (')
  })
})
