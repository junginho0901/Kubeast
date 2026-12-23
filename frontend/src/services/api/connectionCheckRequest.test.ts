import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// What the Connection check read sends and how it is refused: the client's wait is longer than the server's run (a cluster
// that does not answer takes the server's 10 s probe first, the client's default is 10 s), and its 403 is the window's
// own to say, so the permission banner of the page (the forbidden event of every other /cluster/ read) is not raised.

type Modules = {
  client: typeof import('./client')['client']
  clustersApi: typeof import('./clusters')['clustersApi']
  limit: typeof import('./clusters')['CONNECTION_CHECK_TIMEOUT_MS']
  event: typeof import('./client')['FORBIDDEN_EVENT']
}

let m: Modules
let sent: InternalAxiosRequestConfig[]
let heard: unknown[]

const answering = (status: number, data: unknown) => {
  sent = []
  m.client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config)
    if (status >= 400) throw new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, null, { status, statusText: '', data, headers: {}, config })
    return { data, status, statusText: 'OK', headers: {}, config }
  }
}

beforeEach(async () => {
  vi.resetModules()
  const win = Object.assign(new EventTarget(), { location: { search: '' } })
  vi.stubGlobal('window', win)
  m = {
    client: (await import('./client')).client,
    clustersApi: (await import('./clusters')).clustersApi,
    limit: (await import('./clusters')).CONNECTION_CHECK_TIMEOUT_MS,
    event: (await import('./client')).FORBIDDEN_EVENT,
  }
  heard = []
  win.addEventListener(m.event, (e) => heard.push((e as CustomEvent).detail))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the Connection check read', () => {
  it('waits longer than the server runs, and names the row\'s cluster', async () => {
    answering(200, { cluster: 'c2', sections: [] })
    await m.clustersApi.connectionCheck('c2')
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe('/cluster/connection-check')
    expect(sent[0].params).toEqual({ cluster: 'c2' })
    // the server's own run ends at 20 s after a probe of up to 10 s
    expect(sent[0].timeout).toBe(m.limit)
    expect(sent[0].timeout).toBeGreaterThanOrEqual(25_000)
    expect(m.client.defaults.timeout).toBeLessThan(25_000)
  })

  it('raises no permission banner for a 403, which the window says itself, where another cluster read does', async () => {
    answering(403, { detail: 'forbidden: requires admin.clusters.create or admin.clusters.update permission' })
    await expect(m.clustersApi.connectionCheck('c2')).rejects.toMatchObject({ response: { status: 403 } })
    expect(heard).toEqual([])
    await expect(m.client.get('/cluster/pods')).rejects.toMatchObject({ response: { status: 403 } })
    expect(heard).toHaveLength(1)
  })
})
