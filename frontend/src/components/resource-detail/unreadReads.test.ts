import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider, QueryObserver, type QueryKey } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import '@/i18n'
import { PageContextProvider } from '@/components/PageContextProvider'
import { ClusterContext } from '@/contexts/ClusterContext'
import { appQueryClient, noteRead } from '@/services/refusedDown'
import { keepSameRead } from '@/utils/keepSameRead'
import IngressClassDetail from './network-info/IngressClassDetail'
import NetworkPolicies from './NetworkPolicies'
import NodePodsList from './node-info/NodePodsList'
import { drawerPodsKey, drawerPodsRead } from './useServerPods'
import { ownedDisplayPods, workloadPodsLayer } from './workload-info/workloadPodsLayer'

// A pod, ReplicaSet, Ingress or NetworkPolicy list a drawer could not read (on its way, failed, refused) is no "0" and no
// "none"; a refusal of one read of the pods leaves no rows of the other read of the same pods.

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/services/useKubeWatchList', () => ({ useKubeWatchList: () => undefined }))
vi.mock('./useDrawerFollowsObject', () => ({ useDrawerFollowsObject: () => {} }))
vi.mock('./useDrawerFollowsEvents', () => ({ useDrawerFollowsEvents: () => {} }))

const httpError = (status: number, detail: string) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } })
const tr = (_key: string, fallback: string) => fallback

describe('the pods of a table read as one read (a page and the whole list)', () => {
  const filter = { namespace: 'ns', label_selector: 'app=web' }
  const pageKey: QueryKey = drawerPodsKey(filter, 1, 10)
  const wholeKey: QueryKey = ['owned-watched-pods', 'StatefulSet', 'ns', 'web', 'app=web']
  const answering = (qc: QueryClient, key: QueryKey, what: () => unknown) =>
    qc.fetchQuery({ queryKey: key, queryFn: async () => { const w = what(); if (typeof w === 'number') throw httpError(w, `s${w}`); return w }, staleTime: 0, retry: false }).catch(() => undefined)

  const open = () => {
    const qc = appQueryClient()
    keepSameRead(pageKey, [2, 3])
    noteRead(wholeKey, drawerPodsRead(filter))
    return qc
  }

  it('a whole read refused takes the first page down, and a 502 after it does not bring it back', async () => {
    const qc = open()
    await answering(qc, pageKey, () => ({ items: [{ name: 'web-1' }], total: 1 }))
    await answering(qc, wholeKey, () => [{ name: 'web-1' }])
    await answering(qc, wholeKey, () => 403)
    expect(qc.getQueryData(pageKey)).toBeUndefined()
    expect(qc.getQueryData(wholeKey)).toBeUndefined()
    await answering(qc, wholeKey, () => 502)
    expect(qc.getQueryData(pageKey)).toBeUndefined()
    expect(qc.getQueryData(wholeKey)).toBeUndefined()
  })

  it('a page refused takes the whole rows down', async () => {
    const qc = open()
    await answering(qc, wholeKey, () => [{ name: 'web-1' }])
    await answering(qc, pageKey, () => ({ items: [], total: 0 }))
    await answering(qc, pageKey, () => 403)
    expect(qc.getQueryData(wholeKey)).toBeUndefined()
    const obs = new QueryObserver(qc, { queryKey: wholeKey, queryFn: async () => [], enabled: false })
    expect(obs.getCurrentResult().data).toBeUndefined()
  })
})

describe("a workload window's pods and what the chat is told of them", () => {
  const owned = (o: Record<string, unknown>) => ({ pods: [], podsEnabled: true, podsLoaded: false, ...o })

  it('an empty describe list stands in for pods that were not read: the layer does not say 0 pods', () => {
    expect(workloadPodsLayer({ owned_pods: [] }, owned({}), 'ns')).toMatchObject({ known: false, items: [] })
  })

  it('describe pods stand in while the pod read is not answered (a 502 or on its way), and the layer tells them', () => {
    const got = workloadPodsLayer({ owned_pods: [{ name: 'web-0', status: 'Running' }] }, owned({}), 'ns')
    expect(got).toMatchObject({ known: true, total: 1 })
  })

  it('a refused pod read is not replaced by the describe answer, in the window or in the layer', () => {
    const describe = { owned_pods: [{ name: 'web-0', status: 'Running' }] }
    expect(ownedDisplayPods(describe, { pods: [], podsEnabled: false, podsRefused: true })).toEqual([])
    expect(workloadPodsLayer(describe, owned({ podsRefused: true }), 'ns')).toMatchObject({ known: false, total: 0, items: [] })
  })

  it('a workload whose window reads no pods keeps trusting its describe list', () => {
    expect(workloadPodsLayer({ owned_pods: [] }, { pods: [], podsEnabled: false, podsLoaded: false }, 'ns')).toMatchObject({ known: true, total: 0 })
  })
})

const wrap = (qc: QueryClient, child: unknown) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(PageContextProvider, null, child as never))))
const qcOf = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })

describe("a node's pods", () => {
  const props = { podFilter: '', setPodFilter: () => {}, filteredPods: [], pagedPods: [], podPage: 1, setPodPage: () => {}, pageSize: 10, totalPages: 1, tr }
  it('read with no answer say why, not "None"', () => {
    const failed = renderToStaticMarkup(createElement(NodePodsList, { ...props, unread: true, error: httpError(403, 'you may not list pods') }))
    expect(failed).toContain('you may not list pods')
    expect(failed).not.toContain('None')
    expect(renderToStaticMarkup(createElement(NodePodsList, { ...props, unread: true, error: null }))).toContain('data-testid="section-loading"')
  })
  it('read as an empty list say None', () => {
    expect(renderToStaticMarkup(createElement(NodePodsList, { ...props, unread: false, error: null }))).toContain('None')
  })
})

describe('the Ingresses of an IngressClass', () => {
  const rawJson = { metadata: { name: 'nginx' } }
  const draw = (state?: { error?: unknown; data?: unknown }) => {
    const qc = qcOf()
    if (state?.data !== undefined) qc.setQueryData(['ingressclass-used-by', 'nginx'], state.data)
    if (state?.error !== undefined) qc.getQueryCache().build(qc, { queryKey: ['ingressclass-used-by', 'nginx'] }).setState({ status: 'error', error: state.error, data: state.data, fetchStatus: 'idle' } as never)
    return wrap(qc, createElement(IngressClassDetail, { name: 'nginx', rawJson }))
  }
  it('on their way: no "No Ingress" line and no count', () => {
    const html = draw()
    expect(html).not.toContain('No Ingress in the cluster uses')
    expect(html).not.toMatch(/Used by Ingresses \(0\)/)
    expect(html).toContain('data-testid="section-loading"')
  })
  it('failed behind rows held: the rows and the failure line', () => {
    const html = draw({ data: [{ namespace: 'a', name: 'web', age: '1d' }], error: httpError(502, 'ingress index did not answer') })
    expect(html).toContain('web')
    expect(html).toContain('ingress index did not answer')
  })
  it('read and empty: says none', () => {
    expect(draw({ data: [] })).toContain('No Ingress in the cluster uses this IngressClass.')
  })
  it('read and empty for a namespace-limited person: none in the namespaces they see', () => {
    const qc = qcOf()
    qc.setQueryData(['me'], { cluster_namespaces: { self: ['a'] } })
    qc.setQueryData(['ingressclass-used-by', 'nginx'], [])
    const html = wrap(qc, createElement(ClusterContext.Provider, { value: { currentCluster: 'self' } as never }, createElement(IngressClassDetail, { name: 'nginx', rawJson })))
    expect(html).toContain('No Ingress in the namespaces you see uses this IngressClass.')
    expect(html).not.toContain('in the cluster uses')
  })
})

describe("a pod's NetworkPolicies section", () => {
  it('stays, with the reason and the check button, when its read failed', () => {
    const qc = qcOf()
    const key = ['cluster', 'networkpolicies', 'effective', 'ns', 'Pod', 'web-1']
    qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: 'error', error: httpError(502, 'policy read failed'), data: undefined, fetchStatus: 'idle' } as never)
    const html = wrap(qc, createElement(NetworkPolicies, { kind: 'Pod', namespace: 'ns', name: 'web-1' }))
    expect(html).toContain('policy read failed')
    expect(html).toContain('netpol-check-open')
  })
})
