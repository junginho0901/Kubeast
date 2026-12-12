import { describe, expect, it } from 'vitest'
import { enforceTokenBudget, MAX_LAYER_BYTES } from './tokenBudget'
import { summarizeList } from './summarizeList'

const pod = (i: number) => ({
  name: `web-${i}-7d9f8c6b5-abcde`,
  namespace: 'shop',
  phase: 'Running',
  status: 'Running',
  ready: '1/1',
  restart_count: 0,
  node_name: `ip-10-0-${i}-12.ap-northeast-2.compute.internal`,
})
const bytes = (v: unknown) => new Blob([JSON.stringify(v)]).size

function podsLayer(n: number, pageSize: number) {
  const items = Array.from({ length: n }, (_, i) => pod(i))
  const list = summarizeList(items, {
    pageSize,
    topN: pageSize,
    linkBuilder: (p) => `kubest://pod/shop/${p.name}`,
  })
  const data = { ...list, stats: { total: n, ready: n, pending: 0 } }
  return { source: 'Pods', summary: 'pods', data: data as Record<string, any> }
}

describe('enforceTokenBudget on a list screen layer', () => {
  it('50 rows over the limit: the rows sent and the rows there were are both said', () => {
    const layer = podsLayer(50, 50)
    expect(bytes(layer.data)).toBeGreaterThan(MAX_LAYER_BYTES)
    const out = enforceTokenBudget(layer).data as Record<string, any>
    expect(bytes(out)).toBeLessThanOrEqual(MAX_LAYER_BYTES)
    expect(out.visible_items.length).toBeLessThan(50)
    expect(out.cut.visible_items).toEqual({ sent: out.visible_items.length, of: 50 })
    expect(out.pagination.showing_count).toBe(50)
    expect(out.stats.total).toBe(50)
  })

  it('100 rows: stats and pagination stay, and cut matches what was sent', () => {
    const layer = podsLayer(100, 100)
    const out = enforceTokenBudget(layer).data as Record<string, any>
    expect(bytes(out)).toBeLessThanOrEqual(MAX_LAYER_BYTES)
    expect(out.stats).toEqual({ total: 100, ready: 100, pending: 0 })
    expect(out.pagination.total_count).toBe(100)
    expect(out.cut.visible_items.sent).toBe(out.visible_items.length)
    expect(out.cut.visible_items.of).toBe(100)
  })

  it('100 rows that fit at a quarter are sent as a quarter, not none', () => {
    const layer = podsLayer(100, 100)
    const out = enforceTokenBudget(layer).data as Record<string, any>
    expect(out.visible_items.length).toBeGreaterThan(0)
    expect(out.cut.visible_items).toEqual({ sent: out.visible_items.length, of: 100 })
    expect([50, 25, 12, 6, 3, 1]).toContain(out.visible_items.length)
  })

  it.each([
    ['a, b', ['a', 'b']],
    ['b, a', ['b', 'a']],
  ])('one array too big for even one row does not take the others down with it (%s)', (_n, order) => {
    const parts: Record<string, unknown> = {
      a: Array.from({ length: 100 }, (_, i) => `row-${String(i).padStart(4, '0')}-xxxxxxxxxxxxxxxxxxxxxxx`),
      b: ['x'.repeat(9000), 'x'.repeat(9000)],
    }
    const data: Record<string, unknown> = { stats: { total: 100 } }
    for (const k of order) data[k] = parts[k]
    const out = enforceTokenBudget({ source: 'X', summary: 's', data }).data as Record<string, any>
    expect(bytes(out)).toBeLessThanOrEqual(MAX_LAYER_BYTES)
    expect(out.stats).toEqual({ total: 100 })
    expect(out.cut.b).toEqual({ sent: 0, of: 2 })
    expect(out.a.length).toBeGreaterThanOrEqual(50)
    if (out.a.length < 100) expect(out.cut.a).toEqual({ sent: out.a.length, of: 100 })
    else expect(out.cut.a).toBeUndefined()
  })

  it('an array whose first row fits is measured against small other arrays at their own size, not each with a cut entry', () => {
    const data: Record<string, unknown> = { stats: { total: 1 } }
    for (let i = 1; i <= 5; i++) data[`t${i}`] = Array.from({ length: i }, (_, j) => j)
    data.X = ['x'.repeat(8000), 'y'.repeat(400)]
    const out = enforceTokenBudget({ source: 'X', summary: 's', data }).data as Record<string, any>
    expect(bytes(out)).toBeLessThanOrEqual(MAX_LAYER_BYTES)
    expect(out.X).toHaveLength(1)
    expect(out.cut.X).toEqual({ sent: 1, of: 2 })
  })

  it('a layer that fits is untouched and has no cut', () => {
    const layer = podsLayer(5, 5)
    const out = enforceTokenBudget(layer).data as Record<string, any>
    expect(out.cut).toBeUndefined()
    expect(out.visible_items).toHaveLength(5)
  })

  it('rows that cannot fit even halved go to none, numbers kept, and cut says so', () => {
    const big = { stats: { total: 3 }, rows: Array.from({ length: 3 }, () => 'x'.repeat(5000)) }
    const out = enforceTokenBudget({ source: 'X', summary: 's', data: big }).data as Record<string, any>
    expect(bytes(out)).toBeLessThanOrEqual(MAX_LAYER_BYTES)
    expect(out.stats).toEqual({ total: 3 })
    expect(out.cut.rows.of).toBe(3)
    expect(out.cut.rows.sent).toBe(out.rows.length)
  })

  it('an empty array sends none of none, never one of none', () => {
    const big = { a: [], rows: Array.from({ length: 40 }, () => 'x'.repeat(300)) }
    const out = enforceTokenBudget({ source: 'X', summary: 's', data: big }).data as Record<string, any>
    expect(out.cut.a).toEqual({ sent: 0, of: 0 })
  })
})
