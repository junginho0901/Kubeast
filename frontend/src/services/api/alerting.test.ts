import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }))
vi.mock('./client', () => ({ client: http }))

import { ALERTING_TIMEOUT_MS, alertingApi, alertingReceiverApi } from './alerting'

describe('the rule object calls', () => {
  it('waits longer than the server works on one', () => {
    const go = readFileSync(new URL('../../../../services/k8s-service-go/internal/handler/alerting_cr_rules.go', import.meta.url), 'utf8')
    const seconds = Number(/alertingTimeout\s*=\s*(\d+) \* time\.Second/.exec(go)?.[1])
    expect(seconds).toBeGreaterThan(0)
    expect(ALERTING_TIMEOUT_MS).toBeGreaterThanOrEqual(seconds * 1000 + 5000)
  })

  it('name their cluster and that time on every call', async () => {
    for (const f of Object.values(http)) f.mockResolvedValue({ data: {} })
    const body = { namespace: 'mon', name: 'a' } as never
    await alertingApi.list('c2')
    await alertingApi.get('mon', 'a', 'c2')
    await alertingApi.check(body, 'c2')
    await alertingApi.export(body, 'c2')
    await alertingApi.put(body, 'c2')
    await alertingApi.remove('mon', 'a', '5', 'c2')
    await alertingReceiverApi.list('c2')
    await alertingReceiverApi.put('mon', 'a', body, 'c2')
    await alertingReceiverApi.remove('mon', 'a', '5', 'c2')
    const sent = [...http.get.mock.calls.map((c) => c[1]), ...http.post.mock.calls.map((c) => c[2]), ...http.put.mock.calls.map((c) => c[2]), ...http.delete.mock.calls.map((c) => c[1])]
    expect(sent).toHaveLength(9)
    for (const config of sent) expect(config).toMatchObject({ timeout: ALERTING_TIMEOUT_MS, params: { cluster: 'c2' } })
  })
})
