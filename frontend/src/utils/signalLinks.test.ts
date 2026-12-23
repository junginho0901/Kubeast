import { afterEach, describe, expect, it } from 'vitest'
import type { InternalAxiosRequestConfig } from 'axios'

import HREF_CASES from './exploreHref.cases.json'
import { client } from '@/services/api/client'
import { moduleOn, traceStoreEnabledFor } from './features'
import { askSignalLink, consoleLineTraceId, exploreHref, lineTraceUrl, normalizeTraceId, podTracesTarget, readLineLinks, withTraceId } from './signalLinks'
import type { ClusterFeatures } from '@/services/api/types'

// The signal links as the screens ask them of the dashboards module's query pool: one request a click, the pod
// drawer's Traces in Kubeast with the module and a trace store on, the address outside as before otherwise.

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

function answering(data: unknown, seen: InternalAxiosRequestConfig[] = []) {
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    seen.push(config)
    return { data, status: 200, statusText: 'OK', headers: {}, config }
  }
  return seen
}

describe("the console log search's trace link", () => {
  const on: ClusterFeatures = { prometheus: { enabled: true }, modules: { enabled: ['console', 'dashboards'] }, traceStore: { enabled: true, clusters: ['kind-a'] } }
  const id = 'AB12'.repeat(8)

  it("opens in Kubeast's trace view with the module on and a trace store on the cluster, the ID lower-cased", () => {
    expect(consoleLineTraceId(on, 'kind-a', id)).toBe(id.toLowerCase())
  })

  it('stays the configured trace backend with the module off, no trace store on the cluster, an unknown cluster or no valid ID', () => {
    expect(consoleLineTraceId({ ...on, modules: { enabled: ['console'] } }, 'kind-a', id)).toBeNull()
    expect(consoleLineTraceId(on, 'kind-b', id)).toBeNull()
    expect(consoleLineTraceId(undefined, 'kind-a', id)).toBeNull()
    expect(consoleLineTraceId(on, 'kind-a', 'not-a-trace-id')).toBeNull()
    expect(consoleLineTraceId(on, 'kind-a', '0'.repeat(32))).toBeNull()
    expect(consoleLineTraceId(on, 'kind-a', undefined)).toBeNull()
  })
})

describe('the pod drawer\'s Traces', () => {
  const features = (over: Partial<ClusterFeatures>): ClusterFeatures => ({ prometheus: { enabled: true }, ...over })

  it('goes to Kubeast only with the dashboards module and a trace store of the cluster', () => {
    const on = features({ modules: { enabled: ['console', 'dashboards'] }, traceStore: { enabled: true, clusters: ['kind-a'] } })
    expect(moduleOn(on, 'dashboards') && traceStoreEnabledFor(on, 'kind-a')).toBe(true)
    expect(traceStoreEnabledFor(on, 'kind-b')).toBe(false)
    expect(moduleOn(features({ modules: { enabled: ['console'] } }), 'dashboards')).toBe(false)
    expect(moduleOn(undefined, 'dashboards') || traceStoreEnabledFor(null, 'kind-a')).toBe(false)
  })

  it("asks the link once on the click and goes to Explore's Tempo search over the store's range", async () => {
    const seen = answering({ link: { mode: 'auto', kind: 'podToTraces', traces: { on: true, query: '{resource.service.name = "web" && resource.k8s.namespace.name = "apps"}', rangeSeconds: 3600 } } })
    const t = await podTracesTarget('kind-a', { namespace: 'apps', pod: 'web-1', service: 'web' })
    expect(seen).toHaveLength(1)
    expect(seen[0].params).toMatchObject({ link: 'podToTraces', cluster: 'kind-a', namespace: 'apps', pod: 'web-1', service: 'web' })
    const href = new URL(t.href ?? '', 'https://k.example')
    expect(Object.fromEntries(href.searchParams)).toEqual({ store: 'tempo', expr: '{resource.service.name = "web" && resource.k8s.namespace.name = "apps"}', kind: 'traces', from: 'now-3600s', to: 'now', cluster: 'kind-a' })
  })

  it('says why when the link is off or the ask fails, so the screen offers the address outside', async () => {
    answering({ link: { mode: 'auto', kind: 'podToTraces', traces: { on: false, reason: 'the query pool reads no traces of this cluster (features.traceStore)' } } })
    expect(await podTracesTarget('kind-a', { namespace: 'apps', pod: 'web-1', service: 'web' })).toEqual({ reason: 'the query pool reads no traces of this cluster (features.traceStore)' })
    // k8s-service's own route with the pool off: every link off
    answering({ link: { mode: 'off', kind: 'podToTraces', traces: { on: false, reason: 'signal links are off for this cluster (modules.dashboards.signalLinks.mode)' } } })
    expect((await podTracesTarget('kind-a', { namespace: 'apps', pod: 'web-1', service: 'web' })).reason).toContain('signal links are off')
    expect((await podTracesTarget('kind-a', { namespace: 'apps', pod: 'web-1', service: 'web' }, async () => { throw new Error('network down') })).reason).toBe('network down')
  })
})

describe('the asks', () => {
  it('send the kind, the cluster and each attribute as attr, and read the answer of their shape', async () => {
    const seen = answering({ link: { mode: 'auto', kind: 'spanToLogs', logs: { on: false, reason: 'r' } } })
    const a = await askSignalLink('kind-a', 'spanToLogs', { traceId: 't', attr: ['a=1', 'b=2'] })
    expect(a.logs?.reason).toBe('r')
    const url = client.getUri(seen[0])
    expect(url).toContain('/obs/logsearch/status?')
    expect(url).toContain('attr=a%3D1&attr=b%3D2')
    answering({ signalLinks: { mode: 'auto', logToTrace: { on: true, view: true } } })
    expect((await readLineLinks('kind-a')).logToTrace?.view).toBe(true)
    answering({ available: true })
    expect(await readLineLinks('kind-a')).toEqual({ mode: 'off' })
  })
})

// The cases ai-service tests/test_console_links.py runs too: the address the server writes for a tool call's query is the
// one exploreHref writes.
describe("Explore's address, as ai-service writes it", () => {
  it.each(HREF_CASES.cases)('$name', (c) => {
    expect(exploreHref(c.query)).toBe(c.href)
  })
})

describe('the addresses', () => {
  it('of Explore, the trace view and a trace outside', () => {
    expect(exploreHref({ store: 'loki', expr: '{a="b"}', kind: 'logs', from: 1, to: 2 })).toBe('/explore?store=loki&expr=%7Ba%3D%22b%22%7D&kind=logs&from=1&to=2')
    expect(withTraceId('?detail=Pod%2Fapps%2Fweb-1&trace=old', 'abc')).toBe('?detail=Pod%2Fapps%2Fweb-1&trace=abc')
    expect(normalizeTraceId(` ${'AB12'.repeat(4)} `)).toBe('ab12'.repeat(4))
    expect(normalizeTraceId('0000000000000000')).toBeNull()
    const link = { on: true, url: 'https://t.example/trace/{{traceId}}?x={{traceId}}', placeholder: '{{traceId}}' }
    expect(lineTraceUrl(link, 'a/b')).toBe('https://t.example/trace/a%2Fb?x=a%2Fb')
    expect(lineTraceUrl({ ...link, url: 'data:text/html,{{traceId}}' }, 'abc')).toBeNull()
    expect(lineTraceUrl({ ...link, on: false }, 'abc')).toBeNull()
  })
})
