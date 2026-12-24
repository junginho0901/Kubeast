import { readFileSync } from 'node:fs'
import { createElement, type FC, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import ExplorePage from './ExplorePage'

// The order and the parts of Explore's query card: the tools row at its head, the box with Run beside it, the AI line,
// the empty result with the example questions, and the slot of the drill down under the result.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/metrics',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/metrics', snapshotAt: '', contextChanged: false, overlays: [] }),
}
type Props = { signal?: 'metrics' | 'logs' | 'traces'; drilldown?: ReactNode }
const PERMS = ['resource.dashboard.read', 'resource.dashboard.write', 'resource.prometheus.read', 'resource.pod.read', 'ai.tool.dashboards_assist']

function draw(address: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': PERMS }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  qc.setQueryData(['cluster-features', 'kind-a'], {})
  qc.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  // the name read an example question needs is already in the cache (a read answered by the box's suggestions)
  qc.setQueryData(['dashboards', 'explore', 'metrics', 'kind-a', '', '', 'kept'], { value: { available: true, metrics: [{ name: 'container_cpu_usage_seconds_total' }] } })
  const slot = createElement('div', { 'data-testid': 'drilldown-slot' })
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page }, createElement(ExplorePage as FC<Props>, { signal: 'metrics', drilldown: slot })))))))
}
const at = (html: string, testId: string) => html.indexOf(`data-testid="${testId}"`)
const tag = (html: string, testId: string) => html.match(new RegExp(`<[a-z]+[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? ''
const EMPTY = '/metrics?cluster=kind-a'
const RAN = '/metrics?cluster=kind-a&store=prometheus&expr=up&kind=timeseries&from=now-6h&to=now'

describe('the Explore query card', () => {
  it('holds the parts in one order: tools row, box, Run, AI, the empty result, the drill down slot', () => {
    const html = draw(EMPTY)
    const order = ['explore-history-toggle', 'explore-query', 'explore-run', 'explore-ai-text', 'explore-not-run', 'drilldown-slot'].map((id) => at(html, id))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('keeps the keys sentence for screen readers only, and the Run button with its Enter chip', () => {
    const html = draw(EMPTY)
    expect(html).toMatch(/<p class="sr-only">Enter runs the query and Shift\+Enter adds a line\./)
    expect(html).not.toMatch(/<p[^>]*class="mt-1 text-xs text-fg-neutral-muted">Enter runs the query/)
    expect(html).toMatch(/data-testid="explore-run"[^>]*>.*Enter<\/kbd>/)
    // the help is a button with its own name, not a bare icon; its text opens in a popover
    expect(html).toMatch(/data-testid="explore-keys-toggle"[^>]*>(?:<svg[^>]*>.*?<\/svg>)?Help<\/button>/)
    expect(html).not.toContain('data-testid="explore-keys"')
  })

  it('draws History, Saved views and Save view with an empty box and with a query, none of them disabled, and Star only inside History', () => {
    const ids = ['explore-history-toggle', 'explore-saved-views-toggle', 'explore-save-view']
    const empty = draw(EMPTY)
    const full = draw(RAN)
    for (const id of ids) {
      expect(tag(empty, id), id).not.toBe('')
      expect(tag(full, id), id).not.toBe('')
      expect(tag(empty, id), id).not.toContain('disabled')
      expect(tag(full, id), id).not.toContain('disabled')
    }
    expect(empty).not.toContain('data-testid="explore-star-current"')
    expect(full).not.toContain('data-testid="explore-star-current"')
  })

  it('shows the example questions in the empty result only, for a person who may write', () => {
    expect(draw(EMPTY)).toContain('data-testid="explore-ai-q-a"')
    const ran = draw(RAN)
    expect(ran).not.toContain('data-testid="explore-ai-q-a"')
    expect(ran).toContain('data-testid="drilldown-slot"')
  })

  it('makes the query on the same screen from a question: no hand-off to the floating chat', () => {
    const src = readFileSync(new URL('./ExploreAssist.tsx', import.meta.url), 'utf8')
    expect(src).not.toContain('openFloatingChatWith')
    expect(src).toContain('useImperativeHandle')
  })

  it('has no arbitrary Tailwind value in Explore but the width of the page', () => {
    const files = ['ExplorePage.tsx', 'ExploreAssist.tsx', 'QueryBox.tsx', 'builders/QueryTools.tsx', 'builders/LogBuilderPanel.tsx', 'builders/TempoBuilderPanel.tsx', 'savedViews/SavedViewTools.tsx']
    const found = files.flatMap((f) => (readFileSync(new URL(`./${f}`, import.meta.url), 'utf8').match(/[a-z-]+-\[[^\]\s]+\]/g) ?? []))
    expect(found.filter((x) => x !== 'max-w-[1800px]')).toEqual([])
  })

  it('sends a press of Run through the history, as an Enter run goes', () => {
    const src = readFileSync(new URL('./ExplorePage.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/data-testid="explore-run"/)
    expect(src).toContain('onClick={() => pressRun(source, store, draft, run)}')
  })
})
