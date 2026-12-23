import type { InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The connection tests of a cluster (the register dialog's Test, the clusters table's Test): auth-service asks k8s-service
// to dial the cluster and waits for up to 15 s (a 10 s probe and 5 s more), so the client waits longer than that — the
// client's default of 10 s would end an EKS kubeconfig's test (the token is made by a command first) before the
// server's answer, and the dialog would show a failure instead of the access entry it needs.

type Modules = {
  client: typeof import('./client')['client']
  clustersApi: typeof import('./clusters')['clustersApi']
  limit: typeof import('./clusters')['CLUSTER_PROBE_TIMEOUT_MS']
}

let m: Modules
let sent: InternalAxiosRequestConfig[]

const SERVER_PROBE_BUDGET_MS = 15_000

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
  m = {
    client: (await import('./client')).client,
    clustersApi: (await import('./clusters')).clustersApi,
    limit: (await import('./clusters')).CLUSTER_PROBE_TIMEOUT_MS,
  }
  sent = []
  m.client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config)
    return { data: { healthy: true }, status: 200, statusText: 'OK', headers: {}, config }
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the cluster connection tests', () => {
  it('wait past the server\'s probe, for the test of a kubeconfig not yet registered', async () => {
    await m.clustersApi.validateCluster('apiVersion: v1')
    expect(sent[0].url).toBe('/clusters/validate')
    expect(sent[0].timeout).toBe(m.limit)
    expect(sent[0].timeout).toBeGreaterThan(SERVER_PROBE_BUDGET_MS)
  })

  it('wait past the server\'s probe, for the test of a registered cluster', async () => {
    await m.clustersApi.testCluster('c1')
    expect(sent[0].url).toBe('/clusters/c1/test')
    expect(sent[0].timeout).toBe(m.limit)
  })

  it('wait past it on every other call that dials the cluster: Register, Register with a code, Edit and the first setup', async () => {
    const { clusterApi } = await import('./cluster')
    await m.clustersApi.registerCluster({ mode: 'external', display_name: 'x', kubeconfig: 'k' })
    await m.clustersApi.registerWithCode('x', 'code')
    await m.clustersApi.updateCluster('c1', { display_name: 'y' } as never)
    await clusterApi.submitSetup({ mode: 'external', kubeconfig: 'k' })
    expect(sent.map((c) => [c.method, c.url, c.timeout])).toEqual([
      ['post', '/clusters', m.limit],
      ['post', '/clusters', m.limit],
      ['patch', '/clusters/c1', m.limit],
      ['post', '/auth/setup', m.limit],
    ])
  })

  it('leave every other call at the client\'s own limit', async () => {
    await m.client.get('/cluster/pods')
    expect(sent[0].timeout).toBe(m.client.defaults.timeout)
    expect(m.client.defaults.timeout).toBeLessThanOrEqual(10_000)
  })
})
