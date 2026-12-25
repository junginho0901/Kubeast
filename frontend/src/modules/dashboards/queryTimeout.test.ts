import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { client } from '@/services/api/client'
import {
  GATEWAY_READ_TIMEOUT_MS,
  QUERY_TIMEOUT_MS,
  QUERY_WAIT_MARGIN_MS,
  SCOPE_LOOKUP_LIMIT_MS,
  SHARED_RUN_WAIT_MS,
  STORE_PLACE_WAIT_MS,
  STORE_QUERY_TIMEOUT_MS,
  STORE_READ_LIMIT_MS,
  STORE_SERVER_WORST_MS,
  profileApi,
  queryApi,
  traceApi,
} from './api'

// The stores' own read limit is 15 s (k8s-service's metrics client, LOG_SEARCH_TIMEOUT, TRACE_STORE_TIMEOUT and
// PROFILE_STORE_TIMEOUT). A metrics read waits that plus a margin, so a read the store is still answering is not ended by the
// client at the console's 10 s. A log, trace or profile read can wait longer on the server (a place of the log store proxy,
// then its own read, and behind an identical read that runs, that one's too), so its wait is that sum plus the margin. The
// gateway's proxy_read_timeout on those locations is nginx's 60 s default, over both.

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

function recordTimeouts(): Array<{ url: string; timeout: number | undefined }> {
  const sent: Array<{ url: string; timeout: number | undefined }> = []
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), timeout: config.timeout })
    return { data: { available: true, results: [] }, status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}

describe('the time a query read waits', () => {
  it('is, for a metrics read, the store limit plus the margin', () => {
    expect(QUERY_TIMEOUT_MS).toBe(STORE_READ_LIMIT_MS + QUERY_WAIT_MARGIN_MS)
  })

  it('is, for a log, trace or profile read, the longest the server holds it plus the margin, under the gateway', () => {
    expect(STORE_QUERY_TIMEOUT_MS).toBe(STORE_PLACE_WAIT_MS + STORE_READ_LIMIT_MS + SHARED_RUN_WAIT_MS + QUERY_WAIT_MARGIN_MS)
    expect(STORE_QUERY_TIMEOUT_MS).toBeGreaterThan(QUERY_TIMEOUT_MS)
    expect(STORE_QUERY_TIMEOUT_MS).toBeLessThan(GATEWAY_READ_TIMEOUT_MS)
  })

  it('holds the inner limit before the outer one for a shared log read: a place and a read, twice, then the client, then the gateway', () => {
    const serverLongest = 2 * (STORE_PLACE_WAIT_MS + STORE_READ_LIMIT_MS)
    expect(SHARED_RUN_WAIT_MS).toBe(STORE_PLACE_WAIT_MS + STORE_READ_LIMIT_MS)
    expect(serverLongest).toBe(50_000)
    expect(serverLongest + QUERY_WAIT_MARGIN_MS).toBeLessThanOrEqual(STORE_QUERY_TIMEOUT_MS)
    expect(STORE_QUERY_TIMEOUT_MS).toBeLessThan(GATEWAY_READ_TIMEOUT_MS)
  })

  it('counts the scope lookup before the read: the server worst is 52 s, still under the screen wait and the gateway', () => {
    const root = join(__dirname, '../../../..')
    const go = readFileSync(join(root, 'services/k8s-service-go/internal/handler/query_pool_dashboards.go'), 'utf8')
    expect(go).toContain(`const dashboardReadWait = ${SCOPE_LOOKUP_LIMIT_MS / 1000} * time.Second`)
    expect(STORE_SERVER_WORST_MS).toBe(52_000)
    expect(STORE_SERVER_WORST_MS).toBeLessThan(STORE_QUERY_TIMEOUT_MS)
    expect(STORE_QUERY_TIMEOUT_MS).toBeLessThan(GATEWAY_READ_TIMEOUT_MS)
  })

  it('takes its constants from the places that hold them: the Go client limit, the logs wait and read, the chart ceiling and the gateway default', () => {
    const root = join(__dirname, '../../../..')
    const go = readFileSync(join(root, 'services/k8s-service-go/internal/k8s/prometheus_limits.go'), 'utf8')
    expect(go).toContain(`PromReadLimit      = ${STORE_READ_LIMIT_MS / 1000} * time.Second`)
    const values = readFileSync(join(root, 'helm/kubeast/values.yaml'), 'utf8')
    expect(values).toContain(`      queueSeconds: ${STORE_PLACE_WAIT_MS / 1000}\n`)
    expect(values).toMatch(new RegExp(`\\n    maxLines: 1000\\n(?:    #[^\\n]*\\n)*    timeout: ${STORE_READ_LIMIT_MS / 1000}s\\n`))
    const chart = readFileSync(join(root, 'helm/kubeast/templates/_helpers.tpl'), 'utf8')
    expect(chart).toContain(`define "kubeast.storeReadsLongestSeconds" -}}${(2 * (STORE_PLACE_WAIT_MS + STORE_READ_LIMIT_MS)) / 1000}{{- end -}}`)
    // a queueSeconds of 0 is the same wait for a place in the chart's count as on the server and on the screen
    expect(chart).toContain(`define "kubeast.logSearchDefaultQueueSeconds" -}}${STORE_PLACE_WAIT_MS / 1000}{{- end -}}`)
    // the store timeout the pool sends is at most the client's limit less the margin the Go side holds (2 s)
    expect(chart).toContain(`define "kubeast.queryPoolStoreTimeoutCeiling" -}}${STORE_READ_LIMIT_MS / 1000 - 2}{{- end -}}`)
    expect(QUERY_TIMEOUT_MS).toBeGreaterThan((STORE_READ_LIMIT_MS / 1000 - 2) * 1000)
    expect(GATEWAY_READ_TIMEOUT_MS).toBe(60_000)
  })

  it('is on each read by its kind, over the console client default', async () => {
    const sent = recordTimeouts()
    await queryApi.range('c1', 'up', 1, 100, 15)
    await queryApi.instant('c1', 'up', 100)
    await queryApi.logql('c1', '{a="b"}', '2026-12-15T00:00:00Z', '2026-12-15T01:00:00Z', 100)
    await traceApi.search('c1', '{}', { start: '2026-12-15T00:00:00Z', end: '2026-12-15T01:00:00Z', limit: 20, spss: 3 })
    await profileApi.types('c1', { start: '2026-12-15T00:00:00Z', end: '2026-12-15T01:00:00Z' })
    expect(sent.map((s) => s.timeout)).toEqual([QUERY_TIMEOUT_MS, QUERY_TIMEOUT_MS, STORE_QUERY_TIMEOUT_MS, STORE_QUERY_TIMEOUT_MS, STORE_QUERY_TIMEOUT_MS])
    expect(client.defaults.timeout).toBeLessThan(QUERY_TIMEOUT_MS)
  })

  it('of the label list of a profile store carries the profile type', async () => {
    const params: unknown[] = []
    client.defaults.adapter = async (config) => {
      params.push(config.params)
      return { data: { labels: [] }, status: 200, statusText: 'OK', headers: {}, config }
    }
    const range = { start: '2026-12-15T00:00:00Z', end: '2026-12-15T01:00:00Z' }
    await profileApi.labels('c1', range, 'pod', 'main', 'memory:inuse_space:bytes:space:bytes')
    expect(params).toEqual([expect.objectContaining({ label: 'pod', source: 'main', type: 'memory:inuse_space:bytes:space:bytes' })])
  })
})
