import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { client } from '@/services/api/client'
import { builderSource } from '../edit/builder/source'
import { completionSource } from './source'

// The names a query box and the builder suggest come from the store the query names: the read carries its name as source
// and every kept answer is keyed by it, so two stores never share a list of names.

const adapter = client.defaults.adapter
const sent: { url: string; params: Record<string, unknown> }[] = []
beforeEach(() => {
  sent.length = 0
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
    return { data: { available: true, metrics: [], names: [], values: [] }, status: 200, statusText: 'OK', headers: {}, config }
  }
})
afterEach(() => { client.defaults.adapter = adapter })

const keys: unknown[][] = []
const read = <T,>(key: unknown[], run: () => Promise<T>) => { keys.push(key); return run() }
beforeEach(() => { keys.length = 0 })

const FROM = Date.UTC(2026, 11, 4)
const TO = FROM + 3_600_000

describe('the suggestions of a query box', () => {
  it('read the names from the store the query names, and from the default one when it names none', async () => {
    for (const source of ['long-term', undefined]) {
      const prom = completionSource({ store: 'prometheus', cluster: 'c1', source, fromMs: FROM, toMs: TO, read })
      await prom.suggest({ kind: 'metric', prefix: 'up' } as never)
      await prom.suggest({ kind: 'labelName', prefix: '', metric: 'up' } as never)
      await prom.suggest({ kind: 'labelValue', prefix: '', label: 'job', metric: 'up' } as never)
      const logs = completionSource({ store: 'loki', cluster: 'c1', source, fromMs: FROM, toMs: TO, read })
      await logs.suggest({ kind: 'labelName', prefix: '' } as never)
      expect(sent.map((s) => s.params.source), String(source)).toEqual(Array(4).fill(source))
      sent.length = 0
    }
  })

  it('keep the answers of two stores apart', async () => {
    for (const source of ['a', 'b']) {
      await completionSource({ store: 'prometheus', cluster: 'c1', source, fromMs: FROM, toMs: TO, read }).suggest({ kind: 'metric', prefix: 'up' } as never)
    }
    expect(new Set(keys.map((k) => JSON.stringify(k))).size).toBe(2)
  })
})

describe('the builder', () => {
  it('reads metric names, label names and label values from its store and keys them by it', async () => {
    const api = {
      metrics: vi.fn(async (..._a: unknown[]) => ({ available: true, metrics: [] })),
      labels: vi.fn(async (_cluster: string, _o: { source?: string }) => ({ available: true, names: [] as string[], values: [] as string[] })),
    }
    const named = builderSource({ cluster: 'c1', read, api, store: 'long-term' })
    const plain = builderSource({ cluster: 'c1', read, api })
    await named.metrics('up')
    await named.labelNames('up')
    await named.labelValues('job', 'up')
    expect(api.metrics).toHaveBeenLastCalledWith('c1', 'up', undefined, expect.any(Number), 'long-term')
    expect(api.labels.mock.calls.map((c) => c[1].source)).toEqual(['long-term', 'long-term'])
    const namedKeys = keys.map((k) => JSON.stringify(k))
    keys.length = 0
    await plain.metrics('up')
    expect(api.metrics).toHaveBeenLastCalledWith('c1', 'up', undefined, expect.any(Number), undefined)
    expect(namedKeys.includes(JSON.stringify(keys[0]))).toBe(false)
  })
})
