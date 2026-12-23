import { describe, expect, it, vi } from 'vitest'

import { traceqlItemsRead } from './traceqlCompletion'
import type { TraceNames } from './source'

function names(): TraceNames & { tagNames: ReturnType<typeof vi.fn>; tagValues: ReturnType<typeof vi.fn> } {
  return {
    tagNames: vi.fn(async (scope: string) => ({ names: scope === 'span' ? ['http.method', 'cart.id'] : ['service.name'] })),
    tagValues: vi.fn(async () => ({ names: ['GET', 'POST'] })),
  }
}
const labels = (r: { items: { label: string }[] } | null) => (r ? r.items.map((i) => i.label) : [])

describe('TraceQL completion with the trace store names', () => {
  it('reads nothing without a store or at a bare caret a keystroke made', async () => {
    const n = names()
    expect(labels(await traceqlItemsRead('{ span.', 7, false))).toContain('span.http.method')
    await traceqlItemsRead('{ x', 3, false, n)
    expect(n.tagNames).not.toHaveBeenCalled()
    expect(n.tagValues).not.toHaveBeenCalled()
  })

  it('adds the names of the scope typed, one read', async () => {
    const n = names()
    const got = labels(await traceqlItemsRead('{ span.', 7, false, n))
    expect(got).toContain('span.cart.id')
    expect(got.filter((l) => l === 'span.http.method')).toHaveLength(1)
    expect(n.tagNames).toHaveBeenCalledTimes(1)
    expect(n.tagNames).toHaveBeenCalledWith('span')
  })

  it('reads both scopes only when a person opens the list', async () => {
    const n = names()
    const got = labels(await traceqlItemsRead('{ ', 2, true, n))
    expect(got).toEqual(expect.arrayContaining(['span.cart.id', 'resource.service.name']))
    expect(n.tagNames).toHaveBeenCalledTimes(2)
  })

  it('offers the store values of a span attribute, quoted', async () => {
    const n = names()
    const text = '{ span.http.method = "G'
    const r = await traceqlItemsRead(text, text.length, false, n)
    expect(n.tagValues).toHaveBeenCalledWith('span.http.method')
    expect(labels(r)).toEqual(['GET'])
    expect(r!.items[0].snippet).toBe('"GET"$0')
    expect(r!.items[0].filterText).toBe('"GET')
  })

  it('completes a quoted value that holds a slash, a colon or a space', async () => {
    const n = names()
    n.tagValues.mockResolvedValue({ names: ['/cart/items', 'GET /cart', 'a:b'] })
    for (const [text, want] of [['{ span.http.route = "/ca', '/cart/items'], ['{ name = "GET /', 'GET /cart'], ['{ name = "a:', 'a:b']] as const) {
      const r = await traceqlItemsRead(text, text.length, false, n)
      expect(labels(r)).toEqual([want])
      expect(r!.items[0].snippet).toBe(`"${want}"$0`)
    }
  })

  it('keeps the text-only list and says why when the read fails', async () => {
    const n = names()
    n.tagNames.mockResolvedValue({ names: [], failed: 'boom' })
    const r = await traceqlItemsRead('{ span.', 7, false, n)
    expect(r!.failed).toBe('boom')
    expect(labels(r)).toContain('span.http.method')
  })
})
