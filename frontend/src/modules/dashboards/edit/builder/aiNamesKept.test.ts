import { describe, expect, it, vi } from 'vitest'

vi.mock('../../api', () => ({ queryApi: {}, traceApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { builderSource } from './source'

// The AI help's name reads of an editor kept open: an answered read is not asked again, so presses do not spend its reads.

const make = (metrics: (...a: unknown[]) => Promise<unknown>) => builderSource({ cluster: 'a', read: (_key, run) => run(), api: { metrics, labels: vi.fn() } as never }).forAI!()

describe('the names read with namespaces put first', () => {
  it('are still given at the twelfth press of the same question', async () => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'], truncated: true, namespace_names: 1 }))
    const source = make(metrics)
    for (let press = 1; press <= 12; press++) {
      for (const word of ['redis', 'error', '']) expect(await source.metrics(word, ['shop'])).toMatchObject({ items: [{ name: 'up' }], inside: 1 })
    }
    expect(metrics).toHaveBeenCalledTimes(3)
  })

  it('are read again for another namespace, and after a read that failed', async () => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] }))
    metrics.mockRejectedValueOnce(new Error('refused'))
    const source = make(metrics)
    expect((await source.metrics('up', ['shop'])).failed).toBe('refused')
    expect((await source.metrics('up', ['shop'])).failed).toBeUndefined()
    await source.metrics('up', ['billing'])
    expect(metrics).toHaveBeenCalledTimes(3)
  })
})
