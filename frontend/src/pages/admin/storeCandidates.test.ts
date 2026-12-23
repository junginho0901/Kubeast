import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))
vi.mock('@/services/auth', () => ({ onSessionChange: () => undefined }))

import type { ServiceInfo } from '@/services/api/types'
import { MAX_CANDIDATES, candidatesOf, forgetServices, readServices } from './storeCandidates'

const svc = (namespace: string, name: string, ports: number[], extra: Partial<ServiceInfo> = {}): ServiceInfo => ({
  name, namespace, type: 'ClusterIP', cluster_ip: '10.0.0.1', ports: ports.map((port) => ({ port, target_port: String(port), protocol: 'TCP' })), selector: { 'app.kubernetes.io/name': name }, created_at: '', ...extra,
})
const of = (signal: string, list: ServiceInfo[], held: string[] = []) => candidatesOf(signal, list, held).map((c) => `${c.kind} ${c.service}${c.registered ? ' *' : ''}`)

describe('the log and trace store candidates of a cluster', () => {
  it('takes the names and ports of the charts Loki, listing the gateway before the query frontend, the read path and the rest', () => {
    const list = [
      svc('logging', 'loki', [3100, 9095]), svc('logging', 'loki-read', [3100]), svc('logging', 'loki-query-frontend', [3100]),
      svc('logging', 'loki-gateway', [80]),
      svc('logging', 'loki-headless', [3100], { cluster_ip: 'None' }), svc('logging', 'loki-memberlist', [7946]), svc('logging', 'loki-canary', [3500]),
      svc('logging', 'loki-ingester', [3100]), svc('logging', 'loki-compactor', [3100]), svc('logging', 'loki-distributor', [3100]), svc('logging', 'promtail-agent', [3100]),
    ]
    expect(of('logs', list)).toEqual(['loki logging/loki-gateway:80', 'loki logging/loki-query-frontend:3100', 'loki logging/loki-read:3100', 'loki logging/loki:3100'])
  })
  it('takes port 80 for a gateway only', () => {
    expect(of('logs', [svc('l', 'loki', [80]), svc('l', 'loki-gateway', [80])])).toEqual(['loki l/loki-gateway:80'])
    expect(of('traces', [svc('t', 'tempo', [80]), svc('t', 'tempo-gateway', [80, 3200])])).toEqual(['tempo t/tempo-gateway:3200'])
  })
  it('lists Victoria Logs with vlselect before the single server, on 9471 and 9428', () => {
    const list = [svc('v', 'victoria-logs-single-server', [9428]), svc('v', 'vlselect-logs', [9471]), svc('v', 'vlsingle-x', [9428])]
    expect(of('logs', list)).toEqual(['victorialogs v/vlselect-logs:9471', 'victorialogs v/victoria-logs-single-server:9428', 'victorialogs v/vlsingle-x:9428'])
  })
  it('lists Tempo, Jaeger (query only) and Victoria Traces for traces, and nothing of the other signal', () => {
    const list = [
      svc('t', 'tempo-query-frontend', [3200]), svc('t', 'tempo-gateway', [80]), svc('t', 'tempo-distributor', [3200]),
      svc('j', 'jaeger-query', [16686]), svc('j', 'jaeger-collector', [14268]), svc('j', 'jaeger', [16686], { selector: { 'app.kubernetes.io/name': 'jaeger' } }),
      svc('v', 'vtselect', [10471]), svc('v', 'victoria-traces-single', [10428]),
      svc('l', 'loki', [3100]),
    ]
    expect(of('traces', list)).toEqual(['tempo t/tempo-gateway:80', 'tempo t/tempo-query-frontend:3200', 'jaeger j/jaeger-query:16686', 'victoriatraces v/vtselect:10471', 'victoriatraces v/victoria-traces-single:10428'])
    expect(of('logs', list)).toEqual(['loki l/loki:3100'])
  })
  it('finds a Service by its app.kubernetes.io/name when the Service is named otherwise', () => {
    expect(of('logs', [svc('o', 'logs-api', [3100], { selector: { 'app.kubernetes.io/name': 'loki' } })])).toEqual(['loki o/logs-api:3100'])
  })
  it('marks what the stores hold, however it is written there, and drops a Service on another port or with a name the field refuses', () => {
    const list = [svc('logging', 'loki', [3100]), svc('logging', 'loki-read', [3100]), svc('logging', 'loki-other', [9999]), svc('Logging', 'loki-up', [3100])]
    expect(of('logs', list, ['loki+logging/loki:3100', 'logging/https:loki-read:3100/loki'])).toEqual(['loki logging/loki-read:3100 *', 'loki logging/loki:3100 *'])
  })
  it('lists at most ten and an unknown signal none', () => {
    const many = Array.from({ length: 25 }, (_, n) => svc('logging', `loki-x${n}`, [3100]))
    expect(candidatesOf('logs', many)).toHaveLength(MAX_CANDIDATES)
    expect(candidatesOf('metrics', many)).toEqual([])
  })
})

describe('the one read of the cluster', () => {
  beforeEach(() => { get.mockReset(); forgetServices() })
  it('names the cluster, sends the signal to end it, and keeps the answer for a minute only', async () => {
    get.mockResolvedValue({ data: [svc('a', 'loki', [3100])] })
    const ac = new AbortController()
    await readServices('c1', { signal: ac.signal, now: 1000 })
    await readServices('c1', { now: 30_000 })
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/cluster/services/all')
    expect(get.mock.calls[0][1]).toMatchObject({ params: { cluster: 'c1' }, signal: ac.signal })
    await readServices('c1', { now: 61_001 })
    await readServices('c2', { now: 61_002 })
    expect(get).toHaveBeenCalledTimes(3)
  })
  it('reads again when the person presses again, whatever the minute kept', async () => {
    get.mockResolvedValue({ data: [svc('a', 'loki', [3100])] })
    await readServices('c1', { now: 1000 })
    await readServices('c1', { now: 2000, fresh: true })
    expect(get).toHaveBeenCalledTimes(2)
    await readServices('c1', { now: 3000 })
    expect(get).toHaveBeenCalledTimes(2)
  })
  it('lets a refusal through for the screen to say and keeps nothing of it', async () => {
    get.mockRejectedValueOnce(Object.assign(new Error('403'), { response: { status: 403, data: { detail: 'no list on services' } } }))
    await expect(readServices('c1', { now: 1 })).rejects.toMatchObject({ response: { status: 403 } })
    get.mockResolvedValue({ data: [] })
    await readServices('c1', { now: 2 })
    expect(get).toHaveBeenCalledTimes(2)
  })
})
