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

  it.each([['shop', 'redis'], ['결제', 'error']])('are given without the order once they were read twice: %s', async (space, word) => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] }))
    const source = make(metrics)
    for (let press = 1; press <= 40; press++) expect(await source.metrics(word, [space])).toMatchObject({ items: [{ name: 'up' }] })
    expect(metrics.mock.calls.length).toBeGreaterThan(1)
    expect(metrics.mock.calls.length).toBeLessThan(40)
  })

  it.each([['shop', 'redis', 'error'], ['결제', 'error', 'redis']])('spend at most two reads on one question of %s', async (space, word, other) => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] }))
    const source = make(metrics)
    for (let press = 1; press <= 40; press++) await source.metrics(word, [space])
    expect(metrics).toHaveBeenCalledTimes(2)
    await source.metrics(other, [space])
    expect(metrics).toHaveBeenCalledTimes(3)
  })

  it('give the answer held, and say why, when the read again fails', async () => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] }))
    const source = make(metrics)
    await source.metrics('redis', ['shop'])
    metrics.mockRejectedValueOnce(new Error('timed out'))
    expect(await source.metrics('redis', ['shop'])).toMatchObject({ items: [{ name: 'up' }], failed: 'timed out' })
    expect((await source.metrics('redis', ['shop'])).items).toEqual([{ name: 'up' }])
    expect(metrics).toHaveBeenCalledTimes(2)
  })

  it('are taken down when the read again is refused', async () => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] }))
    const source = make(metrics)
    await source.metrics('redis', ['shop'])
    metrics.mockRejectedValue(Object.assign(new Error('403'), { response: { status: 403, data: { detail: 'forbidden' } } }))
    for (let press = 1; press <= 2; press++) expect(await source.metrics('redis', ['shop'])).toEqual({ items: [], truncated: false, failed: 'forbidden' })
  })

  it('are still given, with nothing to say, once other questions have spent the reads', async () => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] }))
    const source = make(metrics)
    for (let word = 0; word < 20; word++) await source.metrics(`word${word}`, ['shop'])
    const again = await source.metrics('word0', ['shop'])
    expect(again.items).toEqual([{ name: 'up' }])
    expect(again.failed).toBeUndefined()
    expect(metrics).toHaveBeenCalledTimes(20)
  })

  it('are still read again after a press that a kept read answered', async () => {
    const metrics = vi.fn(async () => ({ available: true, metrics: ['up'] } as { available: boolean; metrics: string[]; namespace_names?: number }))
    const kept = new Map<string, unknown>()
    const source = builderSource({ cluster: 'a', api: { metrics, labels: vi.fn() } as never, read: async <T,>(key: unknown[], run: () => Promise<T>) => {
      const k = JSON.stringify(key)
      if (!kept.has(k)) kept.set(k, await run())
      return kept.get(k) as T
    } }).forAI!()
    await source.metrics('redis', ['shop'])
    await source.metrics('redis', ['shop'])
    kept.clear()
    metrics.mockResolvedValue({ available: true, metrics: ['up'], namespace_names: 1 })
    expect((await source.metrics('redis', ['shop'])).inside).toBe(1)
    expect(metrics).toHaveBeenCalledTimes(2)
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
