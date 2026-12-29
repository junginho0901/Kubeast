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

  it.each([['shop', 'redis'], ['결제', 'error']])('are read again when the answer lacks the names of %s', async (space, word) => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] } as { available: boolean; metrics: string[]; namespace_names?: number }))
    const source = make(metrics)
    expect((await source.metrics(word, [space])).inside).toBe(0)
    metrics.mockResolvedValue({ available: true, metrics: ['up'], namespace_names: 1 })
    for (let press = 1; press <= 3; press++) expect((await source.metrics(word, [space])).inside).toBe(1)
    expect(metrics).toHaveBeenCalledTimes(2)
  })

  it.each([['shop', 'redis'], ['결제', 'error']])('are given without the order once the reads are spent: %s', async (space, word) => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] }))
    const source = make(metrics)
    for (let press = 1; press <= 40; press++) expect(await source.metrics(word, [space])).toMatchObject({ items: [{ name: 'up' }] })
    expect(metrics.mock.calls.length).toBeGreaterThan(1)
    expect(metrics.mock.calls.length).toBeLessThan(40)
  })

  it('are read again for another namespace, and after a read that failed', async () => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'], namespace_names: 0 }))
    metrics.mockRejectedValueOnce(new Error('refused'))
    const source = make(metrics)
    expect((await source.metrics('up', ['shop'])).failed).toBe('refused')
    expect((await source.metrics('up', ['shop'])).failed).toBeUndefined()
    await source.metrics('up', ['billing'])
    expect(metrics).toHaveBeenCalledTimes(3)
  })
})
