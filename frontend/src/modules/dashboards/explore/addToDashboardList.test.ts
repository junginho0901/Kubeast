import type { InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

type ListQuery = { queryKey: unknown[]; queryFn: (ctx: { signal: AbortSignal }) => Promise<unknown> }
const listRead = vi.hoisted(() => ({ value: { data: undefined as unknown, isPending: false, isError: false, error: null as unknown } }))
const asked = vi.hoisted(() => [] as unknown[])

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (options: unknown) => { asked.push(options); return listRead.value },
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}))

import { client } from '@/services/api/client'
import { LIST_ROWS_READ } from '../api'
import type { DashboardList, DashboardSummary, Panel } from '../model'
import AddToDashboardDialog from './AddToDashboardDialog'

// The dashboards "Add to dashboard" offers come from every page the service answers, as the list screen reads them:
// each page asked with the next of the page before (?after=) until a page has none, at most LIST_ROWS_READ rows, past
// which the window says it read that many and the service has more.

const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }
const row = (n: number, cluster: string, title = `Dashboard ${n}`): DashboardSummary => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name: `d${n}`, title, folder: '', tags: [],
  scope: { cluster }, visibility: 'shared', owner_user_id: 'u1', version: 1, updated_at: '2026-12-04T00:00:00Z',
})
const rows = (from: number, count: number, cluster: string) => Array.from({ length: count }, (_, i) => row(from + i, cluster))

const sent: { url?: string; params?: Record<string, unknown>; signal?: unknown }[] = []
let answer: (n: number) => DashboardList
let adapter: typeof client.defaults.adapter
beforeEach(() => {
  sent.length = 0
  asked.length = 0
  adapter = client.defaults.adapter
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push({ url: config.url, params: config.params, signal: config.signal })
    return { data: answer(sent.length), status: 200, statusText: 'OK', headers: {}, config }
  }
})
afterEach(() => {
  client.defaults.adapter = adapter
  fakeUnmount()
})

const draw = () => fakeRender(() => AddToDashboardDialog({
  panel, cluster: 'kind-a', range: { from: 'now-1h', to: 'now' }, defaultTitle: 'up', mayWrite: () => true, onClose: () => undefined,
}))
const byTestId = (id: string) => elementsOf(draw(), (p) => p['data-testid'] === id)

// the window's list query as it asks it, run as react-query runs it
async function readThroughTheWindow(signal = new AbortController().signal): Promise<DashboardList> {
  listRead.value = { data: undefined, isPending: true, isError: false, error: null }
  draw()
  const query = asked.at(-1) as ListQuery
  expect(query.queryKey).toEqual(['dashboards', 'list', 'explore-targets'])
  return (await query.queryFn({ signal })) as DashboardList
}

describe('the dashboards the window offers', () => {
  it('come from every page of the service, each asked with the next of the page before, the signal on every one', async () => {
    answer = (n) => (n === 1 ? { items: rows(1, 1000, 'kind-b'), total: 1000, more: true, next: 'n1' }
      : n === 2 ? { items: rows(1001, 1000, 'kind-b'), total: 1000, more: true, next: 'n2' }
      : { items: [row(2001, 'kind-a', 'Late'), row(2002, '*', 'Every cluster')], total: 2, more: false })
    const ctl = new AbortController()
    const list = await readThroughTheWindow(ctl.signal)
    expect(sent.map((s) => [s.url, s.params])).toEqual([['/dashboards', {}], ['/dashboards', { after: 'n1' }], ['/dashboards', { after: 'n2' }]])
    expect(sent.every((s) => s.signal === ctl.signal)).toBe(true)
    expect(list).toMatchObject({ total: 2002, more: false })
    expect(list.items).toHaveLength(2002)

    listRead.value = { data: list, isPending: false, isError: false, error: null }
    const offered = elementsOf(byTestId('explore-add-targets'), (p) => p['data-testid'] === 'explore-add-target')
    expect(offered.map((el) => textsOf((el.props as { children: unknown }).children)[0])).toEqual(['Every cluster', 'Late'])
    expect(byTestId('explore-add-more')).toEqual([])
  })

  it('stop at the rows the list reads at most, and the window says how many it read and that the service has more', async () => {
    answer = (n) => ({ items: n === 1 ? [row(1, 'kind-a', 'First'), ...rows(2, 999, 'kind-b')] : rows(n * 1000, 1000, 'kind-b'), total: 1000, more: true, next: `n${n}` })
    const list = await readThroughTheWindow()
    expect(sent).toHaveLength(LIST_ROWS_READ / 1000)
    expect(list).toMatchObject({ total: LIST_ROWS_READ, more: true })

    listRead.value = { data: list, isPending: false, isError: false, error: null }
    expect(elementsOf(byTestId('explore-add-targets'), (p) => p['data-testid'] === 'explore-add-target').map((el) => textsOf((el.props as { children: unknown }).children)[0])).toEqual(['First'])
    expect(textsOf(byTestId('explore-add-more'))).toEqual([`dashboards.explore.add.more ${JSON.stringify({ rows: LIST_ROWS_READ.toLocaleString() })}`])
  })

  it('say nothing of more for a list whose last page has no next, an empty one too', async () => {
    answer = () => ({ items: [], total: 0, more: false })
    const list = await readThroughTheWindow()
    expect(sent).toHaveLength(1)
    listRead.value = { data: list, isPending: false, isError: false, error: null }
    expect(textsOf(byTestId('explore-add-no-targets'))).toEqual(['dashboards.explore.add.noDashboards'])
    expect(byTestId('explore-add-more')).toEqual([])
  })
})
