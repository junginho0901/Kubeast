import { beforeEach, describe, expect, it, vi } from 'vitest'

// Every write names its cluster, so one made while another cluster is being selected does not go there (the client
// adds the selected cluster only where a call names none). The client is replaced.

const client = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }))

vi.mock('./client', () => ({ client }))

import { alertEngineApi, alertEngineRecordApi } from './alertEngine'

const rule = { id: 'r1', cluster_id: 'prod', version: 3 }

beforeEach(() => {
  for (const call of Object.values(client)) call.mockReset().mockResolvedValue({ data: {} })
})

describe('the engine API', () => {
  it('names the rule\'s cluster on a change, a switch and a delete', async () => {
    await alertEngineApi.updateRule(rule, {} as never)
    await alertEngineApi.setRuleEnabled(rule, false)
    await alertEngineApi.deleteRule(rule)
    expect(client.put.mock.calls[0][2].params).toEqual({ cluster: 'prod' })
    expect(client.put.mock.calls[1][1]).toEqual({ enabled: false, version: 3 })
    expect(client.put.mock.calls[1][2].params).toEqual({ cluster: 'prod' })
    expect(client.delete.mock.calls[0][1].params).toEqual({ cluster: 'prod', version: 3 })
  })

  it('names the silence\'s cluster when it makes and ends one', async () => {
    await alertEngineRecordApi.createSilence({ cluster_id: 'prod', matchers: [], duration_minutes: 60, comment: 'x' })
    await alertEngineRecordApi.expireSilence({ id: 's1', cluster_id: 'prod' })
    expect(client.post.mock.calls[0][2].params).toEqual({ cluster: 'prod' })
    expect(client.delete.mock.calls[0][1].params).toEqual({ cluster: 'prod' })
  })

  it('narrows a list only by a cluster that is named', async () => {
    await alertEngineApi.listRules('', 50, 0)
    await alertEngineRecordApi.history('prod', 'r1', '')
    expect(client.get.mock.calls[0][1].params).toEqual({ limit: 50, offset: 0 })
    expect(client.get.mock.calls[1][1].params).toEqual({ cluster: 'prod', rule_id: 'r1', limit: 100 })
  })
})
