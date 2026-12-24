import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PanelRequest, RequestResult } from './queries'
import type { Kept, PanelRead, ReadSnapshot } from './usePanelResult'

// A dashboard panel keeps the drawing before only for a refresh of the same view: the same queries with the variables
// written in, the same range as written and the same cluster. A value of the cluster variable or of another variable
// changed, or another range, draws nothing of the answer before while the new one is read, says the failure of that
// read as a failure (not as a refresh that failed over an older drawing), and the panel tells the floating chat the new
// view's state with no count of the older answer. The view page is drawn as it opens from its address; the query cache
// and the panel hook's ref are the test's: the panel's kept answer is held across draws, as the one mounted panel
// holds it (the page keys a panel by its name alone), and the reads are those the test gives for each request.

const hook = vi.hoisted(() => ({
  kept: null as unknown,
  read: null as unknown,
  answer: (_r: unknown): unknown => ({ skipped: false, pending: true, failed: false, dataUpdatedAt: 0, errorUpdatedAt: 0 }),
}))

vi.mock('./screenHooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./screenHooks')>()
  // the panel is on the screen, measured, and its tab is shown
  return { ...actual, useNearScreen: () => [{ current: null }, true], useWidth: () => [{ current: null }, 600], usePageVisible: () => true }
})

vi.mock('./usePanelResult', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./usePanelResult')>()
  return {
    ...actual,
    usePanelResult: (requests: PanelRequest[], _enabled: boolean, view?: string) => {
      const reads = requests.map((r) => (r.kind === 'skipped'
        ? { skipped: true, pending: false, failed: false, dataUpdatedAt: 0, errorUpdatedAt: 0 }
        : hook.answer(r))) as ReadSnapshot[]
      const out = actual.panelReadOf(hook.kept as Kept | null, reads, view)
      hook.kept = out.kept
      hook.read = out.read
      return out.read
    },
  }
})

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { addDashboardsStrings } from './strings'
import DashboardViewPage from './DashboardViewPage'
import { panelShown } from './panelState'
import { resolveVariables, type ResolvedVariable } from './variableState'
import type { DashboardEnvelope } from './model'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
beforeEach(() => {
  hook.kept = null
  hook.read = null
})

const ID = '00000000-0000-4000-8000-000000000007'
const NOW = Date.now()
const T0 = NOW - 5_000

const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: ID, name: 'pods', title: 'Pods', scope: { cluster: '*' }, version: 2 },
    spec: {
      time: { from: 'now-1h', to: 'now' },
      variables: [
        { name: 'cluster', kind: 'cluster' },
        { name: 'ns', kind: 'custom', options: [{ text: 'shop', value: 'shop' }, { text: 'web', value: 'web' }] },
      ],
      panels: { pods: { kind: 'table', title: 'Pods', queries: [{ refId: 'A', expr: 'kube_pod_info{namespace="$ns"}' }] } },
      layout: { items: [{ panel: 'pods', x: 0, y: 0, w: 12, h: 8 }] },
    },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}
const CLUSTERS = [{ id: 'kind-a', display_name: 'Kind A' }, { id: 'kind-b', display_name: 'Kind B' }]

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: `/dashboards/${ID}`,
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: `/dashboards/${ID}`, snapshotAt: '', contextChanged: false, overlays: [] }),
}

// the variables as the view works them out for the address's var-cluster and var-ns
function variablesFor(cluster: string, ns: string): Promise<ResolvedVariable[]> {
  return resolveVariables(envelope.dashboard.spec.variables ?? [], {
    fromMs: NOW - 3_600_000, toMs: NOW, clusters: CLUSTERS.map((c) => ({ id: c.id, name: c.display_name })),
    scopeCluster: '*', selectedCluster: 'kind-a', selections: { cluster: [cluster], ns: [ns] },
  }, async () => { throw new Error('no query variable here') })
}

// the view page opened at the address, its variables worked out for it
async function draw(cluster: string, ns: string, range = ''): Promise<string> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['dashboards', 'one', ID], envelope)
  qc.setQueryData(['me'], { id: 'u1', name: 'me', permissions_matrix: { '*': ['resource.dashboard.read'] } })
  qc.setQueryData(['clusters-accessible'], CLUSTERS)
  qc.setQueryDefaults(['dashboards', 'variables'], { initialData: await variablesFor(cluster, ns) })
  const address = `/dashboards/${ID}?var-cluster=${cluster}&var-ns=${ns}${range}`
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [address] },
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(PageContextCtx.Provider, { value: page },
              createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) }))))))))
}

const answered = (...names: string[]): ReadSnapshot => {
  const data: RequestResult = {
    frames: names.map((pod) => ({ refId: 'A', name: pod, labels: { pod }, times: [Math.floor(NOW / 1000)], values: [1] })),
    moreSeries: 0,
  }
  return { skipped: false, pending: false, failed: false, data, dataUpdatedAt: T0, errorUpdatedAt: 0 }
}
const onItsWay = (): ReadSnapshot => ({ skipped: false, pending: true, failed: false, dataUpdatedAt: 0, errorUpdatedAt: 0 })
const failed = (status: number, detail: string): ReadSnapshot => ({
  skipped: false, pending: false, failed: true, error: { response: { status, data: { detail } } }, dataUpdatedAt: 0, errorUpdatedAt: T0 + 30_000,
})

const askedCluster = (r: unknown) => (r as { cluster: string }).cluster
const askedExpr = (r: unknown) => (r as { expr: string }).expr
// what the panel tells the floating chat of the read it drew (PanelFrame tells panelShown of it)
const told = () => panelShown(hook.read as PanelRead, 'Pods', 'table')

describe('a dashboard panel after its cluster variable or another variable changes', () => {
  it('draws no series of cluster A under cluster B while B is read, and tells B as loading', async () => {
    hook.answer = (r) => (askedCluster(r) === 'kind-a' ? answered('shop-a-1', 'shop-a-2') : onItsWay())
    const onA = await draw('kind-a', 'shop')
    expect(onA).toContain('shop-a-1')
    expect(told()).toEqual({ title: 'Pods', kind: 'table', state: 'shown', series: 2 })
    // the person picks cluster B in the dashboard's cluster variable: the panel is the same mounted one
    const onB = await draw('kind-b', 'shop')
    expect(onB).not.toContain('shop-a-1')
    expect(onB).toContain('data-testid="panel-waiting"')
    expect(onB).not.toContain('data-testid="panel-refreshing"')
    expect(told()).toEqual({ title: 'Pods', kind: 'table', state: 'loading' })
  })

  it('draws no series of cluster A under cluster B after B\'s read fails, and says it as a failure', async () => {
    hook.answer = (r) => (askedCluster(r) === 'kind-a' ? answered('shop-a-1', 'shop-a-2') : failed(502, 'the store did not answer'))
    expect(await draw('kind-a', 'shop')).toContain('shop-a-1')
    const failedOnB = await draw('kind-b', 'shop')
    expect(failedOnB).not.toContain('shop-a-1')
    expect(failedOnB).toContain('data-testid="panel-error"')
    expect(failedOnB).not.toContain('data-testid="panel-stale"')
    expect(told()).toEqual({ title: 'Pods', kind: 'table', state: 'failed', reason: 'the store did not answer' })
  })

  it('draws no series of namespace shop under namespace web while web is read', async () => {
    hook.answer = (r) => (askedExpr(r).includes('"shop"') ? answered('shop-a-1') : onItsWay())
    expect(await draw('kind-a', 'shop')).toContain('shop-a-1')
    expect(await draw('kind-a', 'web')).not.toContain('shop-a-1')
    expect(told()).toEqual({ title: 'Pods', kind: 'table', state: 'loading' })
  })

  it('draws no series of namespace shop under namespace web after web\'s read fails', async () => {
    hook.answer = (r) => (askedExpr(r).includes('"shop"') ? answered('shop-a-1') : failed(504, 'the store timed out'))
    expect(await draw('kind-a', 'shop')).toContain('shop-a-1')
    const failedOnWeb = await draw('kind-a', 'web')
    expect(failedOnWeb).not.toContain('shop-a-1')
    expect(failedOnWeb).toContain('data-testid="panel-error"')
    expect(failedOnWeb).not.toContain('data-testid="panel-stale"')
    expect(told()).toEqual({ title: 'Pods', kind: 'table', state: 'failed', reason: 'the store timed out' })
  })

  it('draws nothing of the range before under another range', async () => {
    hook.answer = () => answered('shop-a-1')
    expect(await draw('kind-a', 'shop')).toContain('shop-a-1')
    hook.answer = () => onItsWay()
    expect(await draw('kind-a', 'shop', '&from=now-6h&to=now')).not.toContain('shop-a-1')
    expect(told()).toEqual({ title: 'Pods', kind: 'table', state: 'loading' })
  })
})

describe('a dashboard panel refreshed on the same view', () => {
  it('keeps its drawing while the refresh is read, and tells it as shown', async () => {
    hook.answer = () => answered('shop-a-1', 'shop-a-2')
    expect(await draw('kind-a', 'shop')).toContain('shop-a-1')
    hook.answer = () => onItsWay()
    const refreshing = await draw('kind-a', 'shop')
    expect(refreshing).toContain('shop-a-1')
    expect(refreshing).toContain('data-testid="panel-refreshing"')
    expect(told()).toEqual({ title: 'Pods', kind: 'table', state: 'shown', series: 2 })
  })

  it('keeps its drawing with how old it is after the refresh fails, and tells no count of it', async () => {
    hook.answer = () => answered('shop-a-1', 'shop-a-2')
    expect(await draw('kind-a', 'shop')).toContain('shop-a-1')
    hook.answer = () => failed(502, 'the store did not answer')
    const stale = await draw('kind-a', 'shop')
    expect(stale).toContain('shop-a-1')
    expect(stale).toContain('data-testid="panel-stale"')
    const shown = told()
    expect(shown.state).toBe('refresh_failed')
    expect(shown).not.toHaveProperty('series')
    expect(shown.refresh_failed?.age_s).toBe(30)
  })
})
