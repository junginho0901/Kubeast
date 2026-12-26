import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@/i18n'
import { PageContextProvider } from '@/components/PageContextProvider'
import PriorityClassInfo from './PriorityClassInfo'
import RuntimeClassInfo from './RuntimeClassInfo'
import ClusterRoleBindingInfo from './ClusterRoleBindingInfo'
import { drawerPodsKey } from './useServerPods'

// A drawer that lists the pods using its object through the server's pages says what that read did: while it is on its
// way, after it failed or was refused, the title has no count and the section no "No pod" line — a count of 0 or "none"
// is for a read that answered an empty list. The floating chat is told the same.

const ai = vi.hoisted(() => ({ layers: [] as Array<{ source: string; summary?: string; data: Record<string, any> }> }))
vi.mock('@/hooks/useAIContext', () => ({
  useAIContext: (snapshot: { source: string; data: Record<string, any> } | null) => {
    if (snapshot) ai.layers.push(snapshot as never)
  },
}))
vi.mock('@/services/useKubeWatchList', () => ({ useKubeWatchList: () => undefined }))
vi.mock('./useDrawerFollowsObject', () => ({ useDrawerFollowsObject: () => {} }))
vi.mock('./useDrawerFollowsEvents', () => ({ useDrawerFollowsEvents: () => {} }))
const me = vi.hoisted(() => ({ namespaces: null as string[] | null }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, clusterNamespaces: me.namespaces }) }))

const httpError = (status: number, detail: string) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } })
const pod = { name: 'web-1', namespace: 'ns', status: 'Running', node: 'n1', age: '1d' }

type Window = { name: string; Info: ComponentType<any>; props: Record<string, unknown>; describeKey: unknown[]; describe: unknown; filter: Record<string, string>; none: string; limitedNone: string }
const WINDOWS: Window[] = [
  { name: 'PriorityClass', Info: PriorityClassInfo, props: { name: 'high' }, describeKey: ['priorityclass-describe', 'high'], describe: { value: 1000 }, filter: { priority_class: 'high' }, none: 'No pod in the cluster uses this PriorityClass.', limitedNone: 'No pod in the namespaces you see uses this PriorityClass.' },
  { name: 'RuntimeClass', Info: RuntimeClassInfo, props: { name: 'gvisor' }, describeKey: ['runtimeclass-describe', 'gvisor'], describe: { handler: 'runsc' }, filter: { runtime_class: 'gvisor' }, none: 'No pod in the cluster uses this RuntimeClass.', limitedNone: 'No pod in the namespaces you see uses this RuntimeClass.' },
  {
    name: 'ClusterRoleBinding', Info: ClusterRoleBindingInfo, props: { name: 'crb' }, describeKey: ['clusterrolebinding-describe', 'crb'],
    describe: { role_ref_kind: 'ClusterRole', role_ref_name: 'r', subjects: [{ kind: 'ServiceAccount', name: 'sa', namespace: 'ns' }] },
    filter: { service_account: 'ns/sa' }, none: 'No pod uses any of the bound ServiceAccounts.', limitedNone: 'No pod in the namespaces you see uses any of the bound ServiceAccounts.',
  },
]

type Read = { error?: unknown; page?: unknown }
function draw(w: Window, read: Read): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(w.describeKey, w.describe)
  const key = drawerPodsKey(w.filter, 1, 10)
  if (read.page !== undefined) qc.setQueryData(key, read.page)
  if (read.error !== undefined) qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: 'error', error: read.error, data: read.page, fetchStatus: 'idle' } as never)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(PageContextProvider, null, createElement(w.Info, w.props)))))
}

beforeEach(() => { ai.layers = []; me.namespaces = null })

describe.each(WINDOWS)('the $name drawer\'s pods', (w) => {
  it.each([[403, 'You may not list pods'], [502, 'the pod index did not answer']])('a read that failed with %i says why, with no count and no "No pod" line', (status, detail) => {
    const html = draw(w, { error: httpError(status, detail) })
    expect(html).toContain('Could not read the list')
    expect(html).toContain(detail)
    expect(html).not.toContain(w.none)
    expect(html).not.toMatch(/Pods? \(0\)/)
    expect(html).toMatch(/Pods[^<]*\(—\)/)
    const layer = ai.layers.find((l) => l.data.notice === 'beside_list_failed')
    expect(layer?.data.reason).toContain(detail)
  })

  it('a read still on its way has no count and no "No pod" line', () => {
    const html = draw(w, {})
    expect(html).not.toContain(w.none)
    expect(html).not.toMatch(/Pods? \(0\)/)
    expect(html).toContain('data-testid="section-loading"')
  })

  it('an answered empty list says none, and a 502 behind rows held keeps the rows with the failure line', () => {
    const empty = draw(w, { page: { items: [], total: 0 } })
    expect(empty).toContain(w.none)
    expect(empty).not.toContain('Could not read the list')
    const held = draw(w, { page: { items: [pod], total: 1 }, error: httpError(502, 'the pod index did not answer') })
    expect(held).toContain('web-1')
    expect(held).toContain('Could not read the list')
  })
})

// A namespace-limited person's read holds their namespaces only: an empty one is not "none in the cluster".
describe.each(WINDOWS)('the $name drawer for a namespace-limited person', (w) => {
  it('says none in the namespaces they see, not in the cluster', () => {
    me.namespaces = ['team-a']
    const html = draw(w, { page: { items: [], total: 0 } })
    expect(html).toContain(w.limitedNone)
    expect(html).not.toContain(w.none)
  })
})
