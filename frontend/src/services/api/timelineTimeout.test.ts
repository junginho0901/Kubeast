import { beforeEach, describe, expect, it, vi } from 'vitest'

import { readTimeline } from '@/modules/dashboards/panels/consoleReads'
import { client } from './client'
import { topologyApi } from './topology'

// The timeline's reads wait as long as the gateway does, not the client's 10 s.

vi.mock('./client', () => ({ client: { get: vi.fn() } }))

const get = vi.mocked(client.get)
beforeEach(() => { get.mockReset().mockResolvedValue({ data: {} }) })

describe('timeline request limit', () => {
  it.each([
    ['cluster', () => topologyApi.getClusterTimeline()],
    ['namespace', () => topologyApi.getNamespaceTimeline('shop')],
    ['resource', () => topologyApi.getResourceTimeline('shop', 'Deployment', 'web')],
    ['annotations list panel', () => readTimeline('self', 24, 500, '')],
  ])('%s waits 60 s', async (_, read) => {
    await read()
    expect(get.mock.calls[0]?.[1]).toMatchObject({ timeout: 60_000 })
  })
})
