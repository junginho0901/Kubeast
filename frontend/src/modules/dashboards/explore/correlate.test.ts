import { describe, expect, it } from 'vitest'
import type { PanelResult } from '../panels/common'
import { correlationsFor, fieldsOf, plainValue } from './correlate'

const base: PanelResult = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }
const line = (o: Partial<PanelResult['logs'][number]>) => ({ ts: '', namespace: 'apps', pod: 'web-1', container: 'web', line: 'x', ...o })

describe('the fields of an answer', () => {
  it('takes a log line namespace, pod and container once each, at most six', () => {
    const logs = [line({}), line({}), line({ pod: 'web-2' }), line({ pod: 'web-3', container: 'side' }), line({ pod: 'web-4' })]
    const f = fieldsOf({ ...base, logs })
    expect(f.slice(0, 3)).toEqual([{ name: 'namespace', value: 'apps' }, { name: 'pod', value: 'web-1' }, { name: 'container', value: 'web' }])
    expect(f.length).toBe(6)
  })
  it('takes series labels and ignores the others', () => {
    const f = fieldsOf({ ...base, frames: [{ refId: 'A', name: 'a', labels: { pod: 'p1', job: 'x' }, times: [], values: [] }] })
    expect(f).toEqual([{ name: 'pod', value: 'p1' }])
  })
  it('has none without an answer, and drops a value that is not a plain name', () => {
    expect(fieldsOf(null)).toEqual([])
    expect(fieldsOf({ ...base, logs: [line({ pod: 'a"} or vector(1) or {x="', namespace: 'ok-ns', container: '' })] })).toEqual([{ name: 'namespace', value: 'ok-ns' }])
    expect(plainValue('a b')).toBe(false)
    expect(plainValue('a"b')).toBe(false)
  })
})

describe('the queries a field opens in the other stores', () => {
  const all = ['prometheus', 'loki', 'tempo'] as const
  it('goes from logs to the metric and the trace search, never to the store it came from', () => {
    const c = correlationsFor({ name: 'pod', value: 'web-1' }, 'loki', [...all])
    expect(c.map((x) => x.store)).toEqual(['prometheus', 'tempo'])
    expect(c[0].expr).toBe('sum by (pod) (rate(container_cpu_usage_seconds_total{pod="web-1",container!=""}[5m]))')
    expect(c[1].expr).toBe('{ resource.k8s.pod.name = "web-1" }')
  })
  it('goes from a metric to the logs of the cluster\'s own log store', () => {
    const c = correlationsFor({ name: 'namespace', value: 'apps' }, 'prometheus', ['prometheus', 'victorialogs', 'tempo'])
    expect(c.find((x) => x.kind === 'logs')).toEqual({ store: 'victorialogs', expr: '{namespace="apps"}', kind: 'logs' })
  })
  it('offers a service only to the trace store', () => {
    expect(correlationsFor({ name: 'service', value: 'cart' }, 'loki', [...all]).map((x) => x.store)).toEqual(['tempo'])
  })
  it('offers nothing for a store that is not offered, or a value that is not a plain name', () => {
    expect(correlationsFor({ name: 'pod', value: 'p' }, 'prometheus', ['prometheus'])).toEqual([])
    expect(correlationsFor({ name: 'pod', value: 'a"b' }, 'loki', [...all])).toEqual([])
  })
})
