import { describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('../../../services/api/client', () => ({ default: { get }, client: { get } }))

import { customResourcesApi } from '@/services/api/custom_resources'
import { readRuleCrds } from './useRuleCrd'

describe('the rule kind list is read for the cluster the key names', () => {
  it('sends the cluster it was given, and none when it was not', async () => {
    get.mockResolvedValue({ data: [] })
    await customResourcesApi.getCRDs(false, 'c-a')
    expect(get.mock.calls[0][1].params).toEqual({ force_refresh: false, cluster: 'c-a' })
    await customResourcesApi.getCRDs(true)
    expect(get.mock.calls[1][1].params).toEqual({ force_refresh: true })
  })
  it('asks for the cluster of the key', async () => {
    get.mockResolvedValue({ data: [] })
    await readRuleCrds('c-b')
    expect(get.mock.calls.at(-1)?.[1].params.cluster).toBe('c-b')
  })
})
