import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { ClusterFeatures, PrometheusStatus } from '@/services/api/types'
import type { MenuSwitch } from '@/modules/contract'
import { dashboardsModule } from '@/modules/dashboards/contract'
import { menuGroups } from '@/modules/registry'
import { obsSourcesOf, type ObsInput } from '@/utils/obsSources'
import { obsLineSwitches, obsMenuSwitches } from '@/utils/obsMenu'
import type { DashboardSummary } from '../model'
import StarredNav from './StarredNav'
import { STARRED_NAV_MAX, starredNav, startsStarredOnly } from './starredLines'
import { SERVICE_MAP_RANGES, defaultGraphOptions, rangeOf, rangeWindow } from '../serviceMap/serviceMap'

const C = 'c1'
const up: PrometheusStatus = { available: true }
const down: PrometheusStatus = { available: false, source: 'none' }
const feat = (f: Partial<ClusterFeatures> = {}): ClusterFeatures => ({ prometheus: { enabled: true }, ...f })
const input = (over: Partial<ObsInput> = {}): ObsInput => ({ cluster: C, features: undefined, prometheus: undefined, permissionsReady: true, can: () => true, ...over })

const OTHERS: MenuSwitch[] = ['ai', 'alerts', 'cost', 'policyReports', 'investigations', 'hygiene', 'accessRequests', 'accessReview']

// The hrefs of the observability group for what the sources and the person give.
function lines(i: ObsInput, o: { namespaceLimited?: boolean; canListClusters?: boolean } = {}): string[] {
  const s = obsSourcesOf(i)
  const on = { ...Object.fromEntries(OTHERS.map((k) => [k, true])), ...obsMenuSwitches(s), ...obsLineSwitches(s, { namespaceLimited: !!o.namespaceLimited, canListClusters: !!o.canListClusters }) } as Record<MenuSwitch, boolean>
  return menuGroups(on, [dashboardsModule]).flatMap((g) => g.items.map((x) => x.href))
}

const calls = feat({ callGraph: { enabled: true } })

describe('the Service map line', () => {
  it('shows with the call graph on and a metrics store, and not otherwise', () => {
    expect(lines(input({ features: calls, prometheus: up }))).toContain('/service-map')
    expect(lines(input({ features: feat(), prometheus: up }))).not.toContain('/service-map')
    expect(lines(input({ features: calls, prometheus: down }))).not.toContain('/service-map')
    expect(lines(input({ features: undefined }))).not.toContain('/service-map')
    expect(lines(input({ features: calls, prometheus: up, featuresFailed: true }))).not.toContain('/service-map')
  })
})

describe('the Coverage line', () => {
  it('shows with a store and no namespace limit, as the screen\'s own limited rule says', () => {
    expect(lines(input({ features: feat(), prometheus: up }))).toContain('/coverage')
    expect(lines(input({ features: feat(), prometheus: up }), { namespaceLimited: true })).not.toContain('/coverage')
  })

  it('is not there without a store or before the answers came in', () => {
    expect(lines(input({ features: feat(), prometheus: down }))).not.toContain('/coverage')
    expect(lines(input({ features: undefined }))).not.toContain('/coverage')
  })

  it('shows for a log store alone to a person who may read pods only', () => {
    const logs = feat({ logSearch: { enabled: true, clusters: [C] } })
    expect(lines(input({ features: logs, prometheus: down }))).toContain('/coverage')
    expect(lines(input({ features: logs, prometheus: down, can: () => false }))).not.toContain('/coverage')
  })
})

describe('the Data sources line', () => {
  it('leads a person who may list clusters to the Admin clusters page, and is not shown to anyone else', () => {
    const open = lines(input({ features: undefined }), { canListClusters: true })
    expect(open).toContain('/admin/clusters#stores')
    expect(lines(input({ features: undefined }), { canListClusters: false })).not.toContain('/admin/clusters#stores')
    expect(lines(input({ features: undefined }))).toEqual(['/dashboards'])
  })

  it('gives way to the Admin group\'s line with alerting.mode b', () => {
    const b = obsSourcesOf(input({ features: feat({ alerting: { mode: 'b' } }) }))
    expect(obsLineSwitches(b, { namespaceLimited: false, canListClusters: true, alertingB: true })).toMatchObject({ obsStores: false, alertTargets: true })
    expect(obsLineSwitches(b, { namespaceLimited: false, canListClusters: false, alertingB: true })).toMatchObject({ obsStores: false, alertTargets: false })
    expect(obsLineSwitches(b, { namespaceLimited: false, canListClusters: true })).toMatchObject({ obsStores: true, alertTargets: false })
  })

  it('is never active on its own address (the Admin group keeps the highlight)', () => {
    const item = dashboardsModule.menus[0].items.find((i) => i.testId === 'nav-data-sources')!
    expect(item.match?.('/admin/clusters', '')).toBe(false)
  })

  it('keeps the new lines in order after the signals', () => {
    const all = lines(input({ features: feat({ callGraph: { enabled: true }, logSearch: { enabled: true, clusters: [C] }, traceStore: { enabled: true, clusters: [C] } }), prometheus: up }), { canListClusters: true })
    expect(all.slice(-3)).toEqual(['/service-map', '/coverage', '/admin/clusters#stores'])
  })
})

const dash = (n: number): DashboardSummary => ({ id: `id-${n}`, name: `d${n}`, title: `Dash ${n}`, folder: '', tags: [], scope: { kind: 'global' } as never, visibility: 'private' as never, owner_user_id: 'u', version: 1, updated_at: '2026-12-13T00:00:00Z' })

describe('the starred dashboards under the Dashboards line', () => {
  it('keeps the first five and says there are more', () => {
    expect(STARRED_NAV_MAX).toBe(5)
    expect(starredNav([1, 2, 3].map(dash))).toEqual({ lines: [1, 2, 3].map(dash), more: false })
    const six = starredNav([1, 2, 3, 4, 5, 6].map(dash))
    expect(six.lines.map((d) => d.id)).toEqual(['id-1', 'id-2', 'id-3', 'id-4', 'id-5'])
    expect(six.more).toBe(true)
    expect(starredNav(undefined)).toEqual({ lines: [], more: false })
  })

  it('reads ?starred=1 as the starred-only list', () => {
    expect(startsStarredOnly('?starred=1')).toBe(true)
    expect(startsStarredOnly('?tab=recent')).toBe(false)
    expect(startsStarredOnly('')).toBe(false)
  })

  function drawn(open: boolean, items: DashboardSummary[] | null, path = '/dashboards'): string {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (items) qc.setQueryData(['dashboards', 'starred', 'nav'], { items, total: items.length })
    return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(QueryClientProvider, { client: qc }, createElement(StarredNav, { open }))))
  }

  it('draws one link per star and the All starred link while the group is open', () => {
    const html = drawn(true, [1, 2].map(dash))
    expect(html.match(/data-testid="nav-starred-item"/g)).toHaveLength(2)
    expect(html).toContain('href="/dashboards/id-1"')
    expect(html).toContain('href="/dashboards?starred=1"')
    expect(html).toContain('All starred')
  })

  it('marks the open dashboard as the current page', () => {
    expect(drawn(true, [1, 2].map(dash), '/dashboards/id-2')).toContain('aria-current="page"')
    expect(drawn(true, [1, 2].map(dash), '/dashboards')).not.toContain('aria-current')
  })

  function failedRead(status: number | undefined, items?: DashboardSummary[]): string {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    if (items) qc.setQueryData(['dashboards', 'starred', 'nav'], { items, total: items.length })
    const q = qc.getQueryCache().build(qc, { queryKey: ['dashboards', 'starred', 'nav'] })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: Object.assign(new Error('x'), status ? { response: { status } } : {}), errorUpdatedAt: Date.now() })
    return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(StarredNav, { open: true }))))
  }

  it('says a refused read and a failed one, each as itself, and a service with no stars (404) says nothing', () => {
    expect(failedRead(403)).toContain('data-testid="nav-starred-refused"')
    expect(failedRead(500)).toContain('data-testid="nav-starred-failed"')
    expect(failedRead(undefined)).toContain('data-testid="nav-starred-failed"')
    expect(failedRead(404)).toBe('')
  })

  it('keeps the stars it already read under a failure line', () => {
    const html = failedRead(500, [1, 2].map(dash))
    expect(html.match(/data-testid="nav-starred-item"/g)).toHaveLength(2)
    expect(html).toContain('nav-starred-failed')
  })

  it('draws nothing while the group is closed, with no stars, or before the read came in', () => {
    expect(drawn(false, [1].map(dash))).toBe('')
    expect(drawn(true, [])).toBe('')
    expect(drawn(true, null)).toBe('')
  })
})

describe('the Service map screen\'s choices', () => {
  it('reads a window of whole minutes ending now, 15 minutes to 24 hours', () => {
    const now = Date.UTC(2026, 11, 13, 10, 30, 45)
    expect(rangeWindow('1h', now)).toEqual({ start: '2026-12-13T09:30:00.000Z', end: '2026-12-13T10:30:00.000Z' })
    expect(rangeWindow('15m', now).start).toBe('2026-12-13T10:15:00.000Z')
    expect(rangeWindow('24h', now).start).toBe('2026-12-12T10:30:00.000Z')
    expect(SERVICE_MAP_RANGES).toEqual(['15m', '1h', '6h', '24h'])
  })

  it('falls back to one hour for a window it does not know', () => {
    expect(rangeOf(null)).toBe('1h')
    expect(rangeOf('2h')).toBe('1h')
    expect(rangeOf('6h')).toBe('6h')
  })

  it('draws the node graph panel\'s defaults', () => {
    const o = defaultGraphOptions()
    expect([o.namespace, o.errorsOnly, o.colourBy, o.unit]).toEqual(['', false, 'failure', 'workload'])
  })
})
