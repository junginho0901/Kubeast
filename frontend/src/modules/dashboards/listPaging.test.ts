import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import type { InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Layer = { source?: string; summary: string; data?: Record<string, unknown> }
const told = vi.hoisted(() => [] as Layer[])
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null | undefined) => { if (input) told.push(input) } }))

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { addDashboardsStrings } from './strings'
import { dashboardsApi, LIST_ROWS_READ, readList, type ListParams } from './api'
import { listLayer } from './listLayer'
import type { DashboardList, DashboardSummary } from './model'
import DashboardListPage from './DashboardListPage'

// The dashboards list pages through every dashboard the service answers: each page of the service read with the next
// of the page before (?after=) until a page has none, the search and tags sent with each, and the list footer counting
// them all; the floating chat is told the page on screen as a list page tells it, and no count for a list not read.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
beforeEach(() => {
  told.length = 0
})

const row = (n: number, over: Partial<DashboardSummary> = {}): DashboardSummary => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name: `d${n}`, title: `Dashboard ${n}`, folder: '', tags: [],
  scope: { cluster: 'c1' }, visibility: 'shared', owner_user_id: 'u1', version: 1, updated_at: '2026-12-04T00:00:00Z', ...over,
})
const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => row(from + i))

describe('the list read', () => {
  const sent: { url?: string; params?: Record<string, unknown> }[] = []
  let adapter: typeof client.defaults.adapter
  let answers: DashboardList[] = []
  beforeEach(() => {
    sent.length = 0
    adapter = client.defaults.adapter
    client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      sent.push({ url: config.url, params: config.params })
      return { data: answers.shift() ?? { items: [], total: 0, more: false }, status: 200, statusText: 'OK', headers: {}, config }
    }
  })
  afterEach(() => {
    client.defaults.adapter = adapter
  })

  it('reads each page with the next of the page before, the search and tags on every one, until a page has no next', async () => {
    answers = [
      { items: rows(1, 2), total: 2, more: true, next: 'n1' },
      { items: rows(3, 2), total: 2, more: true, next: 'n2' },
      { items: rows(5, 1), total: 1, more: false },
    ]
    const list = await readList({ q: 'node*', tag: ['k8s', 'prod'] })
    expect(sent).toEqual([
      { url: '/dashboards', params: { q: 'node*', tag: ['k8s', 'prod'] } },
      { url: '/dashboards', params: { q: 'node*', tag: ['k8s', 'prod'], after: 'n1' } },
      { url: '/dashboards', params: { q: 'node*', tag: ['k8s', 'prod'], after: 'n2' } },
    ])
    expect(list.items.map((d) => d.name)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5'])
    expect(list).toMatchObject({ total: 5, more: false })
    expect(list.next).toBeUndefined()
  })

  it('reads one page when the first has no next, and sends no after', async () => {
    answers = [{ items: rows(1, 3), total: 3, more: false }]
    const list = await readList({})
    expect(sent).toEqual([{ url: '/dashboards', params: {} }])
    expect(list).toMatchObject({ total: 3, more: false })
  })

  it('sends the after it is given', async () => {
    answers = [{ items: [], total: 0, more: false }]
    await dashboardsApi.list({ after: 'abc' })
    expect(sent).toEqual([{ url: '/dashboards', params: { after: 'abc' } }])
  })

  it('stops past the rows it reads at most and keeps more and the next', async () => {
    const pages: string[] = []
    const fake = vi.fn(async (p?: ListParams): Promise<DashboardList> => {
      pages.push(p?.after ?? '')
      return { items: rows(pages.length * 1000, 1000), total: 1000, more: true, next: `n${pages.length}` }
    })
    const list = await readList({}, undefined, fake)
    expect(fake).toHaveBeenCalledTimes(LIST_ROWS_READ / 1000)
    expect(list.items).toHaveLength(LIST_ROWS_READ)
    expect(list).toMatchObject({ total: LIST_ROWS_READ, more: true, next: `n${LIST_ROWS_READ / 1000}` })
  })

  it('does not read the same page again for a next the service gave twice', async () => {
    const fake = vi.fn(async (): Promise<DashboardList> => ({ items: rows(1, 1), total: 1, more: true, next: 'same' }))
    const list = await readList({}, undefined, fake)
    expect(fake).toHaveBeenCalledTimes(2)
    expect(list).toMatchObject({ total: 2, more: true })
  })

  it('passes the query signal to every page, so a new search stops the old read', async () => {
    const signals: (AbortSignal | undefined)[] = []
    const fake = vi.fn(async (_p?: ListParams, s?: AbortSignal): Promise<DashboardList> => {
      signals.push(s)
      return signals.length < 2 ? { items: rows(1, 1), total: 1, more: true, next: 'n1' } : { items: rows(2, 1), total: 1, more: false }
    })
    const ctl = new AbortController()
    await readList({}, ctl.signal, fake)
    expect(signals).toEqual([ctl.signal, ctl.signal])
  })
})

function draw(answer: { list: DashboardList } | { error: Error }): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['me'], { permissions_matrix: { c1: ['resource.dashboard.read'] } })
  const key = ['dashboards', 'list', '', []]
  if ('list' in answer) qc.setQueryData(key, answer.list)
  else qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: 'error', error: answer.error, fetchStatus: 'idle', errorUpdatedAt: Date.now() })
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(DashboardListPage)))))
}
const base = () => told.filter((l) => (l.source ?? 'base') === 'base').at(-1)

describe('the list screen', () => {
  it('counts every row read in its footer and tells the floating chat the page on screen', () => {
    const html = draw({ list: { items: rows(1, 2500), total: 2500, more: false } })
    const perPage = Number(html.match(/data-testid="dashboards-pager" data-rows-per-page="(\d+)"/)?.[1])
    expect(perPage).toBeGreaterThan(0)
    expect(html).toContain(`Showing 1-${perPage} of 2500`)
    expect(html).toContain(`1 / ${Math.ceil(2500 / perPage)}`)
    expect(html).not.toContain('data-testid="dashboards-more"')
    expect(html.match(/data-testid="dashboards-row"/g)).toHaveLength(perPage)
    const layer = base()
    expect(layer?.data).toMatchObject({ screen: 'dashboards', total: 2500, page: 1, pages: Math.ceil(2500 / perPage) })
    expect(layer?.data?.more).toBeUndefined()
    expect((layer?.data?.items as unknown[]).length).toBe(perPage)
    expect((layer?.data?.items as { id: string }[])[0]).toMatchObject({ id: row(1).id, title: 'Dashboard 1', cluster: 'c1', visibility: 'shared' })
    expect(layer?.summary).toBe(`Dashboards: 2500 · page 1 of ${Math.ceil(2500 / perPage)}`)
  })

  it('says it holds the first rows when the service has more past what it reads', () => {
    const html = draw({ list: { items: rows(1, 30), total: 30, more: true, next: 'n' } })
    expect(html).toContain('data-testid="dashboards-more"')
    expect(html).toContain('The screen read the first 30 dashboards and the service has more.')
    expect(base()?.data).toMatchObject({ total: 30, more: true })
    expect(base()?.summary).toContain('the first 30 the screen read; the service has more')
  })

  it('tells 0 for a list read empty', () => {
    draw({ list: { items: [], total: 0, more: false } })
    expect(base()?.data).toMatchObject({ total: 0, items: [] })
  })

  it('tells why and no count for a list the service refused or did not answer', () => {
    const failure = (status: number) => Object.assign(new Error(`status ${status}`), { response: { status, data: { detail: 'You do not hold resource.dashboard.read on any cluster' } } })
    const html = draw({ error: failure(403) })
    expect(html).toContain('data-testid="dashboards-refused"')
    expect(base()?.data).toEqual({ screen: 'dashboards', filters: {}, state: 'refused', reason: 'You do not hold resource.dashboard.read on any cluster' })
    told.length = 0
    draw({ error: failure(404) })
    expect(base()?.data).toMatchObject({ state: 'not_served' })
    expect(base()?.data?.total).toBeUndefined()
  })

  it('tells no count for a list that failed: the empty row says why', () => {
    draw({ error: Object.assign(new Error('status 500'), { response: { status: 500, data: { detail: 'database down' } } }) })
    expect(base()).toBeUndefined()
    expect(told.find((l) => l.source === 'TableEmptyRow')?.data).toMatchObject({ notice: 'list_failed' })
  })
})

describe('the layer', () => {
  it('names the search and tags it is narrowed by and a dashboard of every cluster as such', () => {
    const layer = listLayer({ q: 'node', tags: ['k8s'], total: 1, more: false, page: 1, pages: 1, rows: [row(1, { scope: { cluster: '*' }, folder: 'infra', tags: ['k8s'] })] })
    expect(layer.summary).toBe('Dashboards (search "node"; tags k8s): 1 · page 1 of 1')
    expect(layer.data).toMatchObject({ filters: { q: 'node', tags: ['k8s'] }, items: [{ folder: 'infra', tags: ['k8s'], cluster: 'every cluster (picked on the dashboard)' }] })
  })
})
