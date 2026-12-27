import type { TFunction } from 'i18next'
import { describe, expect, it } from 'vitest'

import { builderSource, BUILDER_READ_BUDGET, listNote } from './source'
import type { CachedRead } from '../../explore/source'

// The builder's reads: kept a minute by the caller's cache (here a map), narrowed from a whole list, counted against
// the budget of one panel, and each answer's failure said instead of thrown.

function fakeStore() {
  const calls: string[] = []
  const metrics = Array.from({ length: 30 }, (_, i) => ({ name: i < 10 ? `node_cpu_${i}` : `http_${i}`, type: 'counter', help: `h${i}` }))
  const api = {
    metrics: async (_c: string, pattern: string) => {
      calls.push(`metrics:${pattern}`)
      return { available: true, metrics: metrics.filter((m) => m.name.includes(pattern)), truncated: false }
    },
    labels: async (_c: string, o: { label?: string; selector?: string }) => {
      calls.push(`labels:${o.label ?? ''}:${o.selector ?? ''}`)
      return o.label ? { available: true, values: ['a', 'b'] } : { available: true, names: ['__name__', 'job', 'instance'] }
    },
  }
  return { api, calls }
}

function cache(): CachedRead {
  const kept = new Map<string, Promise<unknown>>()
  return <T,>(key: unknown[], run: () => Promise<T>) => {
    const k = JSON.stringify(key)
    if (!kept.has(k)) kept.set(k, run())
    return kept.get(k) as Promise<T>
  }
}

describe('the builder source', () => {
  it('carries the store warnings of a list, and reads a longer word again instead of cutting a partial one', async () => {
    const warnings = ['a part of the store did not answer']
    const calls: string[] = []
    const api = {
      metrics: async (_c: string, p: string) => { calls.push(p); return { available: true, metrics: [{ name: 'a_1' }], warnings } },
      labels: async (_c: string, o: { label?: string }) => (o.label ? { available: true, values: ['a'], warnings } : { available: true, names: ['job'], warnings }),
    }
    const s = builderSource({ cluster: 'c', read: cache(), api })
    expect((await s.metrics('')).warnings).toEqual(warnings)
    expect((await s.metrics('a_')).warnings).toEqual(warnings)
    expect(calls).toEqual(['', 'a_'])
    expect((await s.labelNames('a_1')).warnings).toEqual(warnings)
    expect((await s.labelValues('job', 'a_1')).warnings).toEqual(warnings)
    const t = ((key: string, o?: Record<string, unknown>) => (o ? `${key} ${o.warnings}` : key)) as unknown as TFunction
    expect(listNote(t, { items: [], truncated: true, warnings })).toBe(`dashboards.panel.storeWarnings ${warnings[0]}`)
    expect(listNote(t, { items: [], truncated: true })).toBe('dashboards.builder.cut')
    expect(listNote(t, { items: [], truncated: false })).toBeUndefined()
  })

  it('reads the metric list once and cuts a longer word from it', async () => {
    const { api, calls } = fakeStore()
    const s = builderSource({ cluster: 'c', read: cache(), api })
    expect((await s.metrics('')).items).toHaveLength(30)
    expect((await s.metrics('node')).items).toHaveLength(10)
    expect((await s.metrics('node_cpu_1')).items.map((m) => m.name)).toEqual(['node_cpu_1'])
    expect(calls).toEqual(['metrics:'])
    expect(s.reads()).toBe(1)
  })

  it('reads again for a longer word when the list was cut short', async () => {
    const calls: string[] = []
    const api = {
      metrics: async (_c: string, p: string) => { calls.push(p); return { available: true, metrics: [{ name: 'a_1' }], truncated: true } },
      labels: async () => ({ available: true }),
    }
    const s = builderSource({ cluster: 'c', read: cache(), api })
    await s.metrics('')
    await s.metrics('a_')
    expect(calls).toEqual(['', 'a_'])
  })

  it('serves a reopened list from the kept answers: no read at all', async () => {
    const { api, calls } = fakeStore()
    const read = cache()
    const first = builderSource({ cluster: 'c', read, api })
    await first.metrics('')
    await first.labelNames('up')
    await first.labelValues('job', 'up')
    const reads = calls.length
    const again = builderSource({ cluster: 'c', read, api })
    await again.metrics('')
    await again.labelNames('up')
    await again.labelValues('job', 'up')
    expect(calls.length).toBe(reads)
    expect(again.reads()).toBe(0)
  })

  it('leaves the metric name out of the label names and narrows values by the filters chosen', async () => {
    const { api, calls } = fakeStore()
    const s = builderSource({ cluster: 'c', read: cache(), api })
    expect((await s.labelNames('up')).items).toEqual(['job', 'instance'])
    await s.labelValues('instance', 'up', [{ label: 'job', op: '=', value: 'a"b' }, { label: 'env', op: '=~', value: 'x' }, { label: 'instance', op: '=', value: 'z' }, { label: 'k', op: '=', value: '' }])
    expect(calls).toEqual(['labels::up', 'labels:instance:up{job="a\\"b"}'])
  })

  it('asks the label values of a metric with dots in its name of that metric alone', async () => {
    const { api, calls } = fakeStore()
    const s = builderSource({ cluster: 'c', read: cache(), api })
    await s.labelValues('job', 'http.server.duration', [{ label: 'env', op: '=', value: 'x' }])
    expect(calls).toEqual(['labels:job:{__name__="http.server.duration", env="x"}'])
  })

  it('sends no name that is not one', async () => {
    const { api, calls } = fakeStore()
    const s = builderSource({ cluster: 'c', read: cache(), api })
    expect((await s.labelValues('a b', 'up')).items).toEqual([])
    expect((await s.metrics('a{b')).items).toEqual([])
    await s.labelNames('up{x="1"}')
    expect(calls).toEqual(['labels::'])
  })

  it('stops reading at the budget of one panel and says so, and still answers from what it kept', async () => {
    const { api, calls } = fakeStore()
    const s = builderSource({ cluster: 'c', read: cache(), api, maxReads: 2 })
    await s.labelNames('a')
    await s.labelNames('b')
    const third = await s.labelNames('c')
    expect(third).toEqual({ items: [], truncated: false, failed: 'budget' })
    expect((await s.labelNames('a')).items).toEqual(['job', 'instance'])
    expect(calls).toHaveLength(2)
  })

  it('has a budget under twenty-one reads', () => {
    expect(BUILDER_READ_BUDGET).toBeLessThanOrEqual(20)
  })

  it('answers a failed read with its reason', async () => {
    const api = {
      metrics: async () => { throw { response: { data: { detail: 'Prometheus did not answer' } } } },
      labels: async () => { throw new Error('boom') },
    }
    const s = builderSource({ cluster: 'c', read: cache(), api })
    expect(await s.metrics('')).toEqual({ items: [], truncated: false, failed: 'Prometheus did not answer' })
    expect((await s.labelNames('up')).failed).toBe('boom')
  })

  it('building a panel of a metric, two labels and their values reads at most twenty times', async () => {
    const { api } = fakeStore()
    const s = builderSource({ cluster: 'c', read: cache(), api })
    await s.metrics('')
    await s.metrics('cpu')
    await s.labelNames('node_cpu_1')
    for (const l of ['job', 'instance', 'mode', 'cpu']) await s.labelValues(l, 'node_cpu_1')
    expect(s.reads()).toBeLessThanOrEqual(20)
  })
})
