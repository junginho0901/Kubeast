import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The rule that makes a cluster read of one object's describe, YAML or JSON its window's read goes by the address's whole
// shape: a CRD whose plural is `json`, `yaml` or `describe` has a list address that ends the same way and stays a list read.

type Modules = {
  forbidden: typeof import('../forbiddenStore')
  client: typeof import('./client')
  customResourcesApi: typeof import('./custom_resources')['customResourcesApi']
}

let m: Modules

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
  m = {
    forbidden: await import('../forbiddenStore'),
    client: await import('./client'),
    customResourcesApi: (await import('./custom_resources')).customResourcesApi,
  }
})
afterEach(() => vi.unstubAllGlobals())

describe('the rule for a window read', () => {
  it('a list of a CRD whose plural is json, yaml or describe is no window read', () => {
    for (const plural of ['json', 'yaml', 'describe']) {
      expect(m.client.isWindowReadUrl(`/cluster/custom-resources/example.com/v1/${plural}`), plural).toBe(false)
    }
  })

  it('a refused list of such a CRD still reaches the banner', async () => {
    m.client.client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      throw new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, null, { status: 403, statusText: '', data: { detail: 'forbidden' }, headers: {}, config })
    }
    await m.customResourcesApi.getCustomResourceInstances('example.com', 'v1', 'json').then(() => undefined, () => undefined)
    expect(m.forbidden.forbiddenLabels().length).toBeGreaterThan(0)
  })

  it("the addresses of one object's describe, YAML and JSON are window reads", () => {
    for (const url of [
      '/cluster/namespaces/shop/pods/web-0/describe', '/cluster/nodes/n1/yaml', '/cluster/namespaces/shop/yaml', '/cluster/namespaces/shop/describe',
      '/cluster/resources/json', '/cluster/crds/widgets.example.com/describe', '/cluster/custom-resources/example.com/v1/json/shop/w1/describe',
    ]) expect(m.client.isWindowReadUrl(url), url).toBe(true)
  })
})
