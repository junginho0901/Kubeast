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
import { client } from '@/services/api/client'
import { hygieneApi } from '@/services/api/hygiene'
import ClusterHygiene from './ClusterHygiene'

// A cluster whose lists were refused read "critical 0, warning 0" like a clean one, and a report with no finding came
// as null from servers up to 0.9.1, which the screen could not draw.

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
function open(seed: (qc: QueryClient) => void = () => {}): { html: string; layer: Layer | undefined } {
  pick.cluster = 'c1'
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['clusters', 'all', true], [{ id: 'c1', display_name: 'c1' }])
  seed(qc)
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ClusterHygiene)))))
  return { html, layer: layers[layers.length - 1] }
}
const report = {
  generated_at: '2026-11-15T00:00:00Z', excluded_namespaces: [],
  counts: { critical: 0, warning: 3, info: 0, exempt: 0, critical_not_read: 2, warning_not_read: 1 },
  checks: [{ id: 'rbac.wildcard', severity: 'warning', refs: '', findings: 0, exempt: 0, applies: true, not_read: true }],
  findings: [], collectors: [{ what: 'roles', error: 'Unauthorized' }],
} as unknown as HygieneResponse['report']

describe('Cluster Hygiene with lists that could not be read', () => {
  it('says "Not read" where the count would be a 0, and a floor where it is not', () => {
    const { html, layer } = open((qc) => qc.setQueryData(REPORT_KEY, { ...answer, report }))
    const card = (key: string) => html.split(`data-testid="hygiene-card-${key}"`)[1].split('</button>')[0]
    expect(card('critical')).toContain('>Not read<')
    expect(card('warning')).toContain('>3+<')
    expect(card('info')).toContain('>0<')
    expect(html).toContain('No findings in what could be read.')
    expect(html).not.toContain('Nothing to show.')
    expect(layer?.summary).toContain('critical not read, warning at least 3, info 0, exempt 0')
    expect(layer?.data?.checks?.[0]).toMatchObject({ findings: null, not_read: true })
  })

  it('keeps the number of a count read in part, a 0 as a floor', () => {
    const part = { ...report, counts: { critical: 0, warning: 0, info: 0, exempt: 0, critical_not_read: 1, warning_not_read: 1 } }
    const { html, layer } = open((qc) => qc.setQueryData(REPORT_KEY, { ...answer, report: part }))
    const card = (key: string) => html.split(`data-testid="hygiene-card-${key}"`)[1].split('</button>')[0]
    expect(card('critical')).toContain('>0+<')
    expect(card('exempt')).toContain('>0<')
    expect(layer?.summary).toContain('critical at least 0, warning at least 0, info 0, exempt 0')
    expect(layer?.data?.findings_total).toBe(0)
  })

  it('reads a null finding list of an older server as an empty one', async () => {
    const old = { ...report, findings: null }
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: { ...answer, report: old } })
    expect((await hygieneApi.getHygiene('c1')).report.findings).toEqual([])
    get.mockResolvedValue({ data: { id: 's1', snapshot: { cluster: 'c1', report: old } } })
    expect((await hygieneApi.getHygieneSnapshot('c1', 's1')).snapshot?.report.findings).toEqual([])
    get.mockRestore()
  })
})

describe('a long list of unread lists', () => {
  const collectors = ['pods', 'namespaces', 'roles', 'nodes', 'services'].map((what) => ({ what, error: 'forbidden' }))
  const named = (n: number) => open((qc) => qc.setQueryData(REPORT_KEY, { ...answer, report: { ...report, collectors: collectors.slice(0, n) } })).html

  it('names a few and offers the rest, so the table keeps its place', () => {
    const html = named(5)
    expect(html).toContain('roles')
    expect(html).not.toContain('services')
    expect(html).toContain('Show all 5 lists')
    expect(html).toContain('aria-expanded="false"')
  })

  it('offers nothing for a short list', () => {
    expect(named(3)).not.toContain('hygiene-collectors-more')
  })
})
