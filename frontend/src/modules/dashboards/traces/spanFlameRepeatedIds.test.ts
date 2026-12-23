import { describe, expect, it } from 'vitest'

import { treeOfSpans } from '../panels/flame/model'
import { spanFlameTree } from './spanFlame'
import type { TraceSpan } from './traceModel'

const sp = (id: string, parent: string | undefined, name: string, duration: number) => ({ id, parent, name, duration })
const kinds = (n: { name: string; total: number; children: unknown[] }): [string, number][] => (n.children as { name: string; total: number }[]).map((c) => [c.name, c.total])

describe('the flame of spans that share an ID', () => {
  it('keeps each span under its own name and time', () => {
    const tree = treeOfSpans([sp('s0', undefined, 'n2', 78.8), sp('s0', undefined, 'n3', 92.2), sp('s0', undefined, 'n0', 31.8)])
    expect(kinds(tree).sort()).toEqual([['n0', 31.8], ['n2', 78.8], ['n3', 92.2]].sort())
  })

  it('finds a parent by the first span of its ID', () => {
    const tree = treeOfSpans([sp('p', undefined, 'first', 50), sp('p', undefined, 'second', 40), sp('c', 'p', 'kid', 10)])
    const first = tree.children.find((c) => c.name === 'first')!
    expect(first.children.map((c) => c.name)).toEqual(['kid'])
    expect(tree.children.find((c) => c.name === 'second')!.children).toHaveLength(0)
    expect(first.self).toBe(40)
  })

  it('is the tree it was where no ID is repeated', () => {
    const tree = treeOfSpans([sp('a', undefined, 'root', 100), sp('b', 'a', 'x', 30), sp('c', 'a', 'y', 20), sp('d', 'c', 'z', 5), sp('e', 'e', 'loop', 3)])
    // a span that is its own parent has no time of its own left, as before
    expect(kinds(tree)).toEqual([['root', 100]])
    const root = tree.children[0]
    expect(root.self).toBe(50)
    expect(kinds(root)).toEqual([['x', 30], ['y', 20]])
  })

  it('draws the trace with each repeated span as its own frame', () => {
    const at = '2026-01-01T00:00:00Z'
    const spans: TraceSpan[] = [
      { spanId: 's0', name: 'n2', service: 's', start: at, durationMs: 78.8 },
      { spanId: 's0', name: 'n3', service: 's', start: at, durationMs: 92.2 },
      { spanId: 's0', name: 'n0', service: 's', start: at, durationMs: 31.8 },
    ]
    expect(spanFlameTree(spans).children.map((c) => c.name).sort()).toEqual(['s: n0', 's: n2', 's: n3'])
  })
})
