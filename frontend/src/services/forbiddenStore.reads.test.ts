import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { client } from './api/client'
import { api } from './api'
import { forbiddenLabels, resetForbidden } from './forbiddenStore'

// The reads below go through the app's own API client with only the server's answer faked, so the events the stores
// get are the ones the client sends: a read says what it reads in its query (`params`), which the address must keep.

vi.hoisted(() => {
  ;(globalThis as { window?: unknown }).window ??= new EventTarget()
})

const refused = new Set<string>()
const keyOf = (config: InternalAxiosRequestConfig) => {
  const q = new URLSearchParams(config.params as Record<string, string>)
  for (const k of ['offset', 'limit', 'revision', 'sort', 'dir', 'q', 'refresh', 'start', 'end', 'step']) q.delete(k)
  q.sort()
  return `${config.url}?${q.toString()}`
}

const adapter = client.defaults.adapter
beforeEach(() => {
  resetForbidden()
  client.defaults.adapter = async (config) => {
    if (refused.has(keyOf(config))) {
      throw new AxiosError('Request failed with status code 403', 'ERR_BAD_REQUEST', config, null, { status: 403, statusText: '', data: {}, headers: {}, config })
    }
    return { data: [], status: 200, statusText: 'OK', headers: {}, config }
  }
})
afterEach(() => {
  client.defaults.adapter = adapter
  refused.clear()
})

const show = (ns: string) => {
  ;(window as unknown as { location: { search: string } }).location = { search: ns ? `?namespace=${ns}` : '' }
}
const read = async (url: string, params: Record<string, unknown>) => {
  try { await client.get(url, { params }) } catch { /* the stores hear of it */ }
}
// a read beside a list that says only `listStatus: false` (a describe, YAML or JSON read names its window's own refusal by its address, so it never reaches the banner)
const readBeside = async (url: string, params: Record<string, unknown>) => {
  try { await client.get(url, { params, listStatus: false }) } catch { /* the stores hear of it */ }
}
const refuse = (url: string, params: Record<string, string>) => refused.add(keyOf({ url, params } as unknown as InternalAxiosRequestConfig))
const PODS = '/cluster/pods/page'
const YAML = '/cluster/resources/yaml'

describe('a refusal goes only when the same read answers', () => {
  it('a window listing pods by priority class that was refused stays while the page keeps reading its own pods', async () => {
    show('a')
    refuse(PODS, { priority_class: 'high' })
    await read(PODS, { priority_class: 'high', offset: 0, limit: 10 })
    expect(forbiddenLabels()).toEqual(['Pod'])
    await read(PODS, { namespace: 'a', offset: 0, limit: 50, revision: 'r1' })
    expect(forbiddenLabels()).toEqual(['Pod'])
  })

  it('the same read asked again with another page, limit, order or revision answers the refusal', async () => {
    show('a')
    refuse(PODS, { namespace: 'a' })
    await read(PODS, { namespace: 'a', offset: 0, limit: 50 })
    expect(forbiddenLabels()).toEqual(['Pod'])
    refused.clear()
    await read(PODS, { namespace: 'a', offset: 50, limit: 25, revision: 'r9', sort: 'name', dir: 'desc', q: 'web' })
    expect(forbiddenLabels()).toEqual([])
  })

  it('a page that moves from one namespace to another drops the refusal of the one it left', async () => {
    show('a')
    refuse(PODS, { namespace: 'a' })
    await read(PODS, { namespace: 'a' })
    expect(forbiddenLabels()).toEqual(['Pod'])
    show('b')
    await read(PODS, { namespace: 'b' })
    expect(forbiddenLabels()).toEqual([])
  })

  it('a refusal of a read of several namespaces goes when the page reads one it may', async () => {
    const APPS = '/cluster/applications'
    show('shop,jobs')
    refuse(APPS, { namespaces: 'shop,jobs' })
    await read(APPS, { namespaces: 'shop,jobs' })
    expect(forbiddenLabels()).toHaveLength(1)
    show('shop')
    await read(APPS, { namespaces: 'shop' })
    expect(forbiddenLabels()).toEqual([])
  })

  it('a read of another namespace than the page shows leaves the refusal', async () => {
    show('a')
    refuse(PODS, { namespace: 'a' })
    await read(PODS, { namespace: 'a' })
    await read(PODS, { namespace: 'b' })
    expect(forbiddenLabels()).toEqual(['Pod'])
  })

  it('a read beside a list (listStatus false) that was refused is answered by its own next answer', async () => {
    show('')
    const GPU = '/cluster/gpu/metrics'
    refuse(GPU, {})
    try { await client.get(GPU, { params: {}, listStatus: false } as never) } catch { /* heard */ }
    expect(forbiddenLabels()).toHaveLength(1)
    refused.clear()
    await client.get(GPU, { params: { revision: 'r2' }, listStatus: false } as never)
    expect(forbiddenLabels()).toEqual([])
  })

  it('the address of every namespace ends the same for the first rows and the refusal', async () => {
    show('')
    refuse('/cluster/configmaps/all', {})
    await read('/cluster/configmaps/all', {})
    expect(forbiddenLabels()).toHaveLength(1)
    refused.clear()
    await read('/cluster/configmaps', {})
    expect(forbiddenLabels()).toEqual([])
  })

  it("a refused YAML of one object is not answered by another object's", async () => {
    show('')
    refuse(YAML, { resource_type: 'deployments', name: 'x', namespace: 'a' })
    await readBeside(YAML, { resource_type: 'deployments', name: 'x', namespace: 'a' })
    expect(forbiddenLabels()).toHaveLength(1)
    await readBeside(YAML, { resource_type: 'services', name: 'y', namespace: 'a' })
    expect(forbiddenLabels()).toHaveLength(1)
    refused.clear()
    await readBeside(YAML, { resource_type: 'deployments', name: 'x', namespace: 'a' })
    expect(forbiddenLabels()).toEqual([])
  })
})

describe('a page that moves from every namespace to one it may read', () => {
  it('drops the refusal of the same list read for every namespace (a query namespace)', async () => {
    show('')
    refuse(PODS, {})
    await read(PODS, { offset: 0, limit: 50 })
    expect(forbiddenLabels()).toEqual(['Pod'])
    show('a')
    await read(PODS, { namespace: 'a', offset: 0, limit: 50 })
    expect(forbiddenLabels()).toEqual([])
  })

  it('drops it for a kind whose namespace is in the path', async () => {
    show('')
    refuse('/cluster/configmaps/all', {})
    await read('/cluster/configmaps/all', {})
    expect(forbiddenLabels()).toEqual(['ConfigMap'])
    show('a')
    await read('/cluster/namespaces/a/configmaps', {})
    expect(forbiddenLabels()).toEqual([])
  })

  it('leaves the refusal of a read with another condition (a priority class)', async () => {
    show('')
    refuse(PODS, { priority_class: 'high' })
    await read(PODS, { priority_class: 'high', offset: 0, limit: 10 })
    show('a')
    await read(PODS, { namespace: 'a', offset: 0, limit: 50 })
    expect(forbiddenLabels()).toEqual(['Pod'])
  })
})

describe("a drawer's own pod read", () => {
  it("its refusal is the drawer's: the Pods list behind it hears nothing", async () => {
    show('a')
    refuse(PODS, { priority_class: 'high', offset: '0', limit: '10' })
    await api.getPodPage({ priority_class: 'high', offset: 0, limit: 10 }, true).catch(() => undefined)
    expect(forbiddenLabels()).toEqual([])
  })

  it("a page's own refused read is still heard", async () => {
    show('a')
    refuse(PODS, { priority_class: 'high', offset: '0', limit: '10' })
    await api.getPodPage({ priority_class: 'high', offset: 0, limit: 10 }).catch(() => undefined)
    expect(forbiddenLabels()).toEqual(['Pod'])
  })

  it("its answer is not the Pods list's status", async () => {
    show('a')
    const seen: string[] = []
    const on = (e: Event) => seen.push((e as CustomEvent).detail.state)
    window.addEventListener('kubeast:list-status', on)
    await api.getPodPage({ priority_class: 'high', offset: 0, limit: 10 }, true)
    await api.getPods('a', undefined, false, true)
    window.removeEventListener('kubeast:list-status', on)
    expect(seen).toEqual([])
  })
})

describe('a read that differs only by its refresh flag or time window is the same read', () => {
  it('a Refresh (refresh=1) that answers ends the refusal of the read without it', async () => {
    show('')
    refuse('/cluster/cost/overview', {})
    await read('/cluster/cost/overview', {})
    expect(forbiddenLabels()).toHaveLength(1)
    refused.clear()
    await read('/cluster/cost/overview', { refresh: 1 })
    expect(forbiddenLabels()).toEqual([])
  })

  it('a range read refused with one window is one record, and an answer of another window ends it', async () => {
    show('a')
    const GRAPH = '/cluster/namespaces/a/resource-graph'
    refuse(GRAPH, { range: '1h' })
    await read(GRAPH, { range: '1h', start: 1, end: 2 })
    await read(GRAPH, { range: '1h', start: 3, end: 4 })
    expect(forbiddenLabels()).toHaveLength(1)
    refused.clear()
    await read(GRAPH, { range: '1h', start: 5, end: 6 })
    expect(forbiddenLabels()).toEqual([])
  })
})

