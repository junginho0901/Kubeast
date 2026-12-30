import { beforeEach, describe, expect, it, vi } from 'vitest'

import { client } from '@/services/api/client'
import { topologyApi } from '@/services/api/topology'
import { readTimeline } from './panels/consoleReads'

// The timeline's reads wait as long as the gateway does, not the client's 10 s.

vi.mock('@/services/api/client', () => ({ client: { get: vi.fn() } }))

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

// The panel says no read time, so it does not ask for a list past its time (late_ok).
describe('timeline read of the annotation list panel', () => {
  it('does not ask with late_ok', async () => {
    await readTimeline('self', 24, 500, '')
    expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty('late_ok')
  })
})
