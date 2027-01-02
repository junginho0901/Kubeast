import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import type { HygieneResponse } from '@/services/api/hygiene'
import ClusterHygiene from './ClusterHygiene'

// Cluster Hygiene told the floating chat nothing until its first scan had answered, so the chat had no screen data
// while the page read "Scanning...", and nothing when the scan failed: the first scan is told with the screen's
// sentence and no count, a failed one with the reason the page shows, and a report with its counts.

// the cluster the page picks after its first paint (an effect, which a server render does not run)
const pick = { cluster: '', tab: '', view: '', nulls: 0 }
vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    useState: (initial: unknown) => {
      if (initial === '' && pick.cluster) {
        const cluster = pick.cluster
        pick.cluster = ''
        return real.useState(cluster)
      }
      // the tab, and the sign-off report viewed (the third state that starts as null: message, error, viewId)
      if (initial === 'findings' && pick.tab) {
        const tab = pick.tab
        pick.tab = ''
        return real.useState(tab)
      }
      if (initial === null && pick.view && ++pick.nulls === 3) {
        const view = pick.view
        pick.view = ''
        return real.useState(view)
      }
      return real.useState(initial)
    },
  }
})
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null }) }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
// the page's own layer; the shared notices under it register theirs beside it
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false },
  })
})
beforeEach(() => { layers.length = 0 })

const REPORT_KEY = ['hygiene', 'c1', 'report']
const answer: HygieneResponse = {
  cluster: 'c1', interval_days: 30, last_review: null, next_due: null, due: false,
  report: {
    generated_at: '2026-11-15T00:00:00Z', excluded_namespaces: [], counts: { critical: 2, warning: 1, info: 0, exempt: 0 },
    checks: [], findings: [], collectors: [],
  },
}
const failed = { response: { status: 500, data: { detail: 'listing pods timed out' } }, message: 'Request failed with status code 500' }

function open(seed: (qc: QueryClient) => void = () => {}): { html: string; layer: Layer | undefined } {
  pick.cluster = 'c1'
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['clusters', 'all', true], [{ id: 'c1', display_name: 'c1' }])
  seed(qc)
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ClusterHygiene)))))
  return { html, layer: layers[layers.length - 1] }
}
const counted = (data: Record<string, any> | undefined) => Object.keys(data ?? {}).filter((k) => /(^|_)(total|count|counts)$|^findings$/.test(k))

describe('Cluster Hygiene, told to the floating chat', () => {
  it('says the first scan with the sentence the page shows, and no count', () => {
    const { html, layer } = open()
    expect(html).toContain('Scanning…')
    expect(layer?.summary).toBe('cluster hygiene check — c1: scanning...')
    expect(layer?.data).toEqual({ cluster: 'c1', tab: 'findings', viewing_snapshot: false, scanning: true })
    expect(counted(layer?.data)).toEqual([])
  })

  it('says a scan that failed with the reason the page shows, and no count', () => {
    const { html, layer } = open((qc) => {
      const q = qc.getQueryCache().build(qc, { queryKey: REPORT_KEY })
      q.setState({ ...q.state, status: 'error', error: failed as unknown as Error, errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).toContain('data-testid="hygiene-error"')
    expect(html).toContain('listing pods timed out')
    expect(html).not.toContain('Scanning…')
    expect(layer?.summary).toBe('cluster hygiene check — c1: listing pods timed out')
    expect(layer?.data?.report_failed).toEqual({ status: 500, reason: 'listing pods timed out' })
    expect(counted(layer?.data)).toEqual([])
  })

  it('says a report with the counts its cards show', () => {
    const { html, layer } = open((qc) => qc.setQueryData(REPORT_KEY, answer))
    expect(html).toContain('data-testid="hygiene-summary"')
    expect(layer?.summary).toBe('cluster hygiene check — c1: critical 2, warning 1, info 0, exempt 0')
    expect(layer?.data?.scanning).toBeUndefined()
    expect(layer?.data?.findings_total).toBe(3)
    expect(layer?.data?.lists_not_read).toBeUndefined()
  })

  it('says the lists that could not be read and the checks that did not run, not only their 0', () => {
    const report = {
      ...answer.report, collectors: [{ what: 'pods', error: 'forbidden' }],
      checks: [{ id: 'upgrade.removed-api.helm', severity: 'critical', findings: 0, exempt: 0, applies: false }],
    } as unknown as HygieneResponse['report']
    const { layer } = open((qc) => qc.setQueryData(REPORT_KEY, { ...answer, report }))
    expect(layer?.summary).toContain('1 lists could not be read, so their checks were skipped')
    expect(layer?.data?.lists_not_read).toEqual([{ what: 'pods', error: 'forbidden' }])
    expect(layer?.data?.checks?.[0]?.applies).toBe(false)
  })
})

// A read that fails when the page asks for it: the key is not known before the page builds it
function failing(qc: QueryClient, which: 'history' | 'snapshot', status: number, detail: string, held?: unknown) {
  const cache = qc.getQueryCache()
  const build = cache.build.bind(cache) as (...a: unknown[]) => any
  ;(cache as any).build = (client: unknown, options: { queryKey: unknown[] }, state: unknown) => {
    const q = build(client, options, state)
    if (options.queryKey[2] === which) q.setState({ ...q.state, data: held, status: 'error', error: { response: { status, data: { detail } }, message: detail }, errorUpdatedAt: 1, errorUpdateCount: 1 })
    return q
  }
}

describe('Cluster Hygiene past sign-offs, told to the floating chat', () => {
  it('says the sign-off list could not be read, not that the cluster was never signed off', () => {
    pick.tab = 'history'
    const { html, layer } = open((qc) => { qc.setQueryData(REPORT_KEY, answer); failing(qc, 'history', 502, 'the store did not answer') })
    expect(html).not.toContain('This cluster has not been signed off yet.')
    expect(html).toContain('data-testid="hygiene-history-error"')
    expect(layer?.data?.history_failed).toEqual({ status: 502, reason: 'the store did not answer' })
  })
  it('says a sign-off report that could not be read failed, not that it is still scanning', () => {
    pick.view = 's1'
    pick.nulls = 0
    const { html, layer } = open((qc) => { qc.setQueryData(REPORT_KEY, answer); failing(qc, 'snapshot', 502, 'the stored report did not answer') })
    expect(html).not.toContain('Scanning…')
    expect(html).toContain('the stored report did not answer')
    expect(layer?.data?.scanning).toBeUndefined()
    expect(layer?.data?.report_failed).toEqual({ status: 502, reason: 'the stored report did not answer' })
  })
  it('says a sign-off list read as empty and then not read again failed, not that it has no sign-offs', () => {
    pick.tab = 'history'
    const { html, layer } = open((qc) => { qc.setQueryData(REPORT_KEY, answer); failing(qc, 'history', 502, 'the store did not answer', { items: [], total: 0, page: 1, limit: 10 }) })
    expect(html).toContain('data-testid="hygiene-history-error"')
    expect(layer?.data?.history_failed).toEqual({ status: 502, reason: 'the store did not answer' })
    expect(layer?.data?.sign_offs_total).toBeUndefined()
  })
  it('offers Back to now when the stored report could not be read, and no "Nothing to show"', () => {
    pick.view = 's1'
    pick.nulls = 0
    const { html } = open((qc) => { qc.setQueryData(REPORT_KEY, answer); failing(qc, 'snapshot', 502, 'the stored report did not answer') })
    expect(html).toContain('data-testid="hygiene-snapshot-back"')
    expect(html).not.toContain('Nothing to show.')
  })
  it('says the sign-off list refresh failed beside the rows held', () => {
    pick.tab = 'history'
    const held = { items: [{ id: 'h1', reviewed_at: '2026-11-01T00:00:00Z', reviewed_by_email: 'a@example.test', note: '', counts: { critical: 1, warning: 0, info: 0, exempt: 0 } }], total: 1, page: 1, limit: 10 }
    const { html } = open((qc) => { qc.setQueryData(REPORT_KEY, answer); failing(qc, 'history', 502, 'the store did not answer', held) })
    expect(html).toContain('data-testid="hygiene-history-row"')
    expect(html).toContain('data-testid="refresh-failed"')
  })
})
