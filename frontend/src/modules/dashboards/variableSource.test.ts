import { beforeEach, describe, expect, it, vi } from 'vitest'

import { queryApi } from './api'
import { makeVariableFetcher, readLabelNames, searchVariableStore } from './queries'
import { resolveVariables } from './variableState'
import type { Variable } from './model'

// A variable that names a metrics store reads that store, as a panel's query does; one that names none sends what it
// sent before.
const labels = vi.spyOn(queryApi, 'labels')
const metrics = vi.spyOn(queryApi, 'metrics')
const range = vi.spyOn(queryApi, 'range')

const ctx = { fromMs: 0, toMs: 3_600_000, selections: {}, scopeCluster: 'c1', selectedCluster: 'c1', builtIns: {} } as unknown as Parameters<typeof resolveVariables>[1]
const fetcher = makeVariableFetcher((_key, read) => read())
const variable = (fn: string, source?: string): Variable => ({ name: 'v', kind: 'query', store: 'prometheus', query: { fn, expr: fn === 'metrics' ? 'node_' : 'up', label: 'pod' }, ...(source ? { source } : {}) })

beforeEach(() => {
  labels.mockReset().mockResolvedValue({ available: true, values: ['a'], names: ['a'], truncated: true })
  metrics.mockReset().mockResolvedValue({ available: true, metrics: ['node_load1'], truncated: true })
  range.mockReset().mockResolvedValue({ available: true, results: [] } as unknown as Awaited<ReturnType<typeof queryApi.range>>)
})

describe('the store of a query variable', () => {
  it('is the one the variable names, in every read of it', async () => {
    const [values] = await resolveVariables([variable('label_values', 'second')], ctx, fetcher)
    await resolveVariables([variable('label_names', 'second')], ctx, fetcher)
    await resolveVariables([variable('query_result', 'second')], ctx, fetcher)
    expect(labels.mock.calls.map((c) => c[1].source)).toEqual(['second', 'second'])
    expect(range.mock.calls[0]?.[7]).toBe('second')

    labels.mockClear()
    await searchVariableStore(values.search!, 'a', { fromMs: 0, toMs: 3_600_000 }, new AbortController().signal)
    await readLabelNames('c1', { fromMs: 0, toMs: 3_600_000 }, new AbortController().signal, 'second')
    expect(labels.mock.calls.map((c) => c[1].source)).toEqual(['second', 'second'])

    const [names] = await resolveVariables([variable('metrics', 'second')], ctx, fetcher)
    await searchVariableStore(names.search!, 'load', { fromMs: 0, toMs: 3_600_000 }, new AbortController().signal)
    expect(metrics.mock.calls.map((c) => c[4])).toEqual(['second', 'second'])
  })

  it('is the default one for a variable that names none', async () => {
    await resolveVariables([variable('label_values')], ctx, fetcher)
    await resolveVariables([variable('metrics')], ctx, fetcher)
    expect(labels.mock.calls[0]?.[1]).not.toHaveProperty('source')
    expect(metrics.mock.calls[0]).toHaveLength(2)
  })
})
