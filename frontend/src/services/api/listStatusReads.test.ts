import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A list's empty row says what the API client saw of that list (services/listStatusStore, keyed by the API segment).
// A read beside the list in the same segment — the GPU metrics next to the GPU lists, a Service drawer's Prometheus
// sums next to the Services list — is not the list: its 502 must not read as "Could not load gpu (server error 502):
// GPU metric gpu_util: …" over a list that answered, and its answer must not clear a failure of the list.

type Answer = { status: number; data?: unknown }
type Modules = {
  store: typeof import('../listStatusStore')
  forbidden: typeof import('../forbiddenStore')
  client: typeof import('./client')['client']
  gpuApi: typeof import('./gpu')['gpuApi']
  networkApi: typeof import('./network')['networkApi']
}

const GPU_LIST = { total_gpu_capacity: 0, total_gpu_allocatable: 0, total_gpu_used: 0, total_gpu_waiting: 0, gpu_nodes: [], gpu_pods: [] }
const PROMETHEUS_SILENT = 'GPU metric gpu_util: metrics store error: prometheus request failed (status 503): store down'

let m: Modules
let answers: Record<string, Answer>

const answering = (routes: Record<string, Answer>) => {
  answers = routes
  m.client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const a = answers[String(config.url)]
    if (!a) throw new Error(`no answer for ${config.url}`)
    if (a.status >= 400) {
      throw new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, null, { status: a.status, statusText: '', data: a.data, headers: {}, config })
    }
    return { data: a.data, status: a.status, statusText: 'OK', headers: {}, config }
  }
}
const settled = (p: Promise<unknown>) => p.then(() => undefined, () => undefined)

beforeEach(async () => {
  // the stores listen on window from their first import: a fresh set of modules hears this window's events
  vi.resetModules()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
  m = {
    store: await import('../listStatusStore'),
    forbidden: await import('../forbiddenStore'),
    client: (await import('./client')).client,
    gpuApi: (await import('./gpu')).gpuApi,
    networkApi: (await import('./network')).networkApi,
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the GPU lists and the GPU metrics beside them', () => {
  it('a list that answered keeps no failure when only the metrics read failed', async () => {
    answering({
      '/cluster/gpu/dashboard': { status: 200, data: GPU_LIST },
      '/cluster/gpu/metrics': { status: 502, data: { detail: PROMETHEUS_SILENT } },
    })
    await m.gpuApi.getGPUDashboard()
    await settled(m.gpuApi.getGPUMetrics())
    expect(m.store.getListStatus('gpu')).toBeUndefined()
  })

  it("the metrics answering does not clear the list's own failure", async () => {
    answering({
      '/cluster/gpu/dashboard': { status: 502, data: { detail: 'list nodes: the server is currently unable to handle the request' } },
      '/cluster/gpu/metrics': { status: 200, data: { available: true, gpu_count: 0, gpus: [] } },
    })
    await settled(m.gpuApi.getGPUDashboard())
    await m.gpuApi.getGPUMetrics()
    expect(m.store.getListStatus('gpu')).toEqual({ state: 'error', code: 502, reason: 'list nodes: the server is currently unable to handle the request' })
  })

  it("a failure of the list itself is still the list's, with the server's reason", async () => {
    answering({ '/cluster/gpu/dashboard': { status: 500, data: { detail: 'list pods: etcd timed out' } } })
    await settled(m.gpuApi.getGPUDashboard())
    expect(m.store.getListStatus('gpu')).toEqual({ state: 'error', code: 500, reason: 'list pods: etcd timed out' })
  })
})

// A 403 on the same read (the cluster refuses the user its Prometheus) went into the segment's forbidden state, and
// GPU Nodes' empty row said "You do not have permission to view gpu" over a list that answered. The banner still
// names the refused read.
describe('a refused read beside the list', () => {
  const REFUSED = { detail: 'services "prometheus:9090" is forbidden: User "kubeast:viewer" cannot get resource "services/proxy"' }

  it("the GPU metrics refused: the GPU list keeps no refusal, the banner names it, and it is not the list's answer", async () => {
    answering({ '/cluster/gpu/metrics': { status: 403, data: REFUSED } })
    await settled(m.gpuApi.getGPUMetrics())
    expect(m.forbidden.isListForbidden('gpu')).toBe(false)
    expect(m.forbidden.forbiddenLabels()).toEqual(['gpu'])
    expect(m.store.isKindServed('gpu')).toBe(false)
  })

  it('the list refused after its metrics is still the list refused', async () => {
    answering({
      '/cluster/gpu/metrics': { status: 403, data: REFUSED },
      '/cluster/gpu/dashboard': { status: 403, data: { detail: 'nodes is forbidden' } },
    })
    await settled(m.gpuApi.getGPUMetrics())
    await settled(m.gpuApi.getGPUDashboard())
    expect(m.forbidden.isListForbidden('gpu')).toBe(true)
    expect(m.store.isKindServed('gpu')).toBe(true)
  })

  it("a Service drawer's sums refused leave the Services list unrefused", async () => {
    answering({ '/cluster/namespaces/web/services/api/backend-usage': { status: 403, data: { detail: 'limited to namespaces (web)' } } })
    await settled(m.networkApi.serviceBackendUsage('web', 'api'))
    expect(m.forbidden.isListForbidden('services')).toBe(false)
    expect(m.forbidden.forbiddenLabels()).toEqual(['Service'])
  })
})

describe("the Services list and a Service drawer's backend sums", () => {
  const usage = '/cluster/namespaces/web/services/api/backend-usage'

  it('the sums failing on a silent Prometheus leave the list as it answered', async () => {
    answering({
      '/cluster/namespaces/web/services': { status: 200, data: [] },
      [usage]: { status: 502, data: { detail: 'metrics store error: prometheus proxy request failed (status 503)' } },
    })
    await m.networkApi.getServices('web')
    await settled(m.networkApi.serviceBackendUsage('web', 'api'))
    expect(m.store.getListStatus('services')).toBeUndefined()
  })

  it("a failure of the Services list is still the list's", async () => {
    answering({
      '/cluster/namespaces/web/services': { status: 500, data: { detail: 'list services: etcd timed out' } },
      [usage]: { status: 200, data: { available: true } },
    })
    await settled(m.networkApi.getServices('web'))
    await m.networkApi.serviceBackendUsage('web', 'api')
    expect(m.store.getListStatus('services')).toEqual({ state: 'error', code: 500, reason: 'list services: etcd timed out' })
  })
})

describe('a list turned away without a server error', () => {
  const statusAfter = async (status: number, detail: string) => {
    answering({ '/cluster/pods/all': { status, data: { detail } } })
    await settled(m.client.get('/cluster/pods/all'))
    return m.store.getListStatus('pods')
  }

  it('says it could not load for the rate limit and for a cluster that is gone', async () => {
    expect(await statusAfter(429, 'rate limit exceeded for cluster c1')).toMatchObject({ state: 'error', code: 429 })
    expect(await statusAfter(404, 'cluster not found')).toMatchObject({ state: 'error', code: 404 })
  })

  it.each([
    '/cluster/pods/all', '/cluster/nodes', '/cluster/namespaces/shop/pods', '/cluster/custom-resources/g.example/v1/widgets', '/cluster/gpu/dashboard',
  ])('says it could not load a list whose address answered 404: %s', async (url) => {
    answering({ [url]: { status: 404, data: { detail: 'the server could not find the requested resource' } } })
    await settled(m.client.get(url))
    const { listSegmentFromUrl } = await import('@/utils/forbiddenResource')
    expect(m.store.getListStatus(listSegmentFromUrl(url))).toMatchObject({ state: 'error', code: 404 })
  })

  it.each(['/cluster/pvs/data', '/cluster/namespaces/shop/describe', '/cluster/storageclasses/fast'])('keeps a 404 of an object address out of the list: %s', async (url) => {
    answering({ [url]: { status: 404, data: { detail: 'not found' } } })
    await settled(m.client.get(url))
    const { listSegmentFromUrl } = await import('@/utils/forbiddenResource')
    expect(m.store.getListStatus(listSegmentFromUrl(url))).toBeUndefined()
  })

  it('takes a 404 about one object as before: it says nothing about the list', async () => {
    answering({ '/cluster/namespaces/shop/pods/web-1': { status: 404, data: { detail: 'pods "web-1" not found' } } })
    await settled(m.client.get('/cluster/namespaces/shop/pods/web-1'))
    expect(m.store.getListStatus('pods')).toBeUndefined()
  })
})
