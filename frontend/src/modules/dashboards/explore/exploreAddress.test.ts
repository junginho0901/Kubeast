import { describe, expect, it } from 'vitest'

import { exploreHref } from '@/utils/signalLinks'
import { resultOf } from '../links/spanLinkResult'
import { timeText } from '../useRangeLabel'
import { addressNamespace, addressRun, addressStartsRun, type RunOf } from './exploreAddress'

// A link opened from the trace view changes the address of an Explore page that is already drawn: the page must read its
// query, range, store and cluster from the new address (signal-links.spec.ts's click path), not keep the first query.

const DEFAULTS = { from: 'now-1h', to: 'now' }
const store = (v: string | null) => (v === 'loki' || v === 'victorialogs' || v === 'tempo' ? v : 'prometheus')
const asked = (href: string) => addressRun(new URL(href, 'https://k.example').searchParams, DEFAULTS, store)
const urlCluster = (href: string) => new URL(href, 'https://k.example').searchParams.get('cluster')

const before: RunOf = { store: 'loki', expr: '{app="cart"}', from: 'now-15m', to: 'now', namespace: '' }

describe("Explore reads its address again when it changes", () => {
  const span = resultOf('spanToLogs', {
    mode: 'auto', kind: 'spanToLogs',
    logs: { on: true, query: '{k8s_pod_name="cart-1"} | trace_id="ab"', start: '2026-12-04T09:59:58Z', end: '2026-12-04T10:00:02Z', store: 'loki' },
  }, 'kind-a')

  it("a span's logs link starts a run of its own query, range and store on the cluster it was read on", () => {
    expect(span.state).toBe('go')
    const href = span.state === 'go' ? span.href : ''
    expect(urlCluster(href)).toBe('kind-a')
    const want = asked(href)
    expect(want).toMatchObject({ store: 'loki', expr: '{k8s_pod_name="cart-1"} | trace_id="ab"' })
    expect(addressStartsRun(want, urlCluster(href), 'kind-a', before)).toBe(true)
  })

  it('the metrics links carry the cluster too, and an address without one is as it was', () => {
    const m = resultOf('spanToMetrics', {
      mode: 'auto', kind: 'spanToMetrics',
      metrics: { on: true, start: '2026-12-04T09:59:00Z', end: '2026-12-04T10:01:00Z', queries: [{ name: 'CPU', store: 'prometheus', query: 'up' }] },
    }, 'kind-a')
    expect(m.state === 'menu' && m.queries[0].href).toContain('cluster=kind-a')
    expect(exploreHref({ store: 'loki', expr: 'x', kind: 'logs', from: 1, to: 2 })).not.toContain('cluster')
  })

  it('the run the page made itself, or a cluster switched alone, is not run again', () => {
    expect(addressStartsRun({ ...before }, 'kind-a', 'kind-a', before)).toBe(false)
    expect(addressStartsRun({ ...before }, 'kind-b', 'kind-b', before)).toBe(false)
  })

  it('waits while the address names a cluster the console has not chosen yet, and without a query or a cluster', () => {
    const next = { ...before, expr: '{app="cart"} |= "x"' }
    expect(addressStartsRun(next, 'kind-b', 'kind-a', before)).toBe(false)
    expect(addressStartsRun(next, 'kind-b', 'kind-b', before)).toBe(true)
    expect(addressStartsRun(null, null, 'kind-a', before)).toBe(false)
    expect(addressStartsRun(next, null, '', before)).toBe(false)
  })

  it('a namespace is read from the address for a log or trace store only, and one alone is a new run', () => {
    const at = (query: string) => new URLSearchParams(query)
    expect(addressNamespace(at('store=loki&namespace=apps'), 'loki')).toEqual({ namespace: 'apps', refused: false })
    expect(addressNamespace(at('store=tempo&namespace=shop-2'), 'tempo')).toEqual({ namespace: 'shop-2', refused: false })
    expect(addressNamespace(at('store=loki'), 'loki')).toEqual({ namespace: '', refused: false })
    for (const [store, ns] of [['prometheus', 'apps'], ['loki', 'Apps'], ['loki', 'a/b'], ['tempo', '-a'], ['loki', 'a'.repeat(64)]]) {
      expect(addressNamespace(at(`namespace=${encodeURIComponent(ns)}`), store), `${store} ${ns}`).toEqual({ namespace: '', refused: true })
    }
    expect(asked('/explore?store=loki&expr=x&namespace=apps')).toMatchObject({ namespace: 'apps' })
    expect(asked('/explore?store=prometheus&expr=x&namespace=apps')).toMatchObject({ namespace: '' })
    expect(addressStartsRun({ ...before, namespace: 'apps' }, null, 'kind-a', before)).toBe(true)
    expect(addressStartsRun({ ...before, namespace: 'apps' }, null, 'kind-a', { ...before, namespace: 'apps' })).toBe(false)
  })

  it('a new range or store alone is a new run', () => {
    expect(addressStartsRun({ ...before, from: '1', to: '2' }, null, 'kind-a', before)).toBe(true)
    expect(addressStartsRun({ ...before, store: 'victorialogs' }, null, 'kind-a', before)).toBe(true)
  })
})

describe("the Time range choice of a range held as milliseconds", () => {
  it('reads as dates, not as the numbers', () => {
    expect(timeText('1796795549254')).not.toContain('1796795549254')
    expect(timeText('now-1h')).toBe('now-1h')
  })
})
