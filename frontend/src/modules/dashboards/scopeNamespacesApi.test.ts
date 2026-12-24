import { afterEach, describe, expect, it } from 'vitest'

import { client } from '@/services/api/client'
import { queryApi } from './api'
import { heldKey } from './incremental'

// The pool's Prometheus reads carry ?namespaces= (comma-separated) only when a read is given namespaces; a read given none
// sends the bytes it sent before. A read narrowed to namespaces does not share its held range with the same query of another scope.

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

function recording(): Array<{ url: string; params: Record<string, unknown> }> {
  const sent: Array<{ url: string; params: Record<string, unknown> }> = []
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
    return { data: { available: true, results: [] }, status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}

describe('the namespaces of a Prometheus read', () => {
  it('are sent as one comma-separated parameter by an instant and a range read that are given them', async () => {
    const sent = recording()
    await queryApi.instant('c1', 'up', 100, undefined, 'dashboard/stat', undefined, ['a', 'b'])
    await queryApi.range('c1', 'up', 1, 100, 15, undefined, 'dashboard/stat', undefined, ['a', 'b'])
    expect(sent.map((s) => s.params.namespaces)).toEqual(['a,b', 'a,b'])
  })

  it('are left out of a read that is given none, whose parameters are as they were', async () => {
    const sent = recording()
    await queryApi.instant('c1', 'up', 100, undefined, 'dashboard/stat')
    await queryApi.range('c1', 'up', 1, 100, 15, undefined, undefined, undefined, [])
    expect(sent.map((s) => Object.keys(s.params).sort())).toEqual([['cluster', 'query', 'time'], ['cluster', 'end', 'query', 'start', 'step']])
  })

  it('make a held range of their own, and leave the key of a read with none as it was', () => {
    const base = { cluster: 'c1', expr: 'up', step: 15 }
    expect(heldKey(base)).toBe(JSON.stringify(['c1', '', 'up', 15]))
    expect(heldKey({ ...base, namespaces: [] })).toBe(heldKey(base))
    expect(heldKey({ ...base, namespaces: ['a'] })).not.toBe(heldKey(base))
  })
})
