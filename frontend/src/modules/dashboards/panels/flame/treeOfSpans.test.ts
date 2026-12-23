import { describe, expect, it } from 'vitest'

import { buildTree, treeOfSpans, type Stack } from './model'

type S = { id: string; parent?: string; name: string; duration: number }

// the tree the stacks of every span's path make: what treeOfSpans made before it placed each span once
function reference(spans: readonly S[]) {
  const byId = new Map(spans.map((s) => [s.id, s]))
  const kids = new Map<string, number>()
  for (const s of spans) if (s.parent && byId.has(s.parent)) kids.set(s.parent, (kids.get(s.parent) ?? 0) + s.duration)
  const stacks: Stack[] = spans.map((s) => {
    const path: string[] = []
    const seen = new Set<string>()
    for (let cur: S | undefined = s; cur && !seen.has(cur.id); cur = cur.parent ? byId.get(cur.parent) : undefined) {
      seen.add(cur.id)
      path.unshift(cur.name)
    }
    return { path, weight: Math.max(0, s.duration - (kids.get(s.id) ?? 0)) }
  })
  return buildTree(stacks, 'trace')
}

describe('treeOfSpans places each span once', () => {
  it('makes the tree the stack of every span makes, merged by name, for a trace of mixed shape', () => {
    let seed = 7
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const spans: S[] = Array.from({ length: 400 }, (_, i) => ({
      id: `s${i}`, parent: i === 0 || next() < 0.05 ? undefined : `s${Math.floor(next() * i)}`, name: `n${Math.floor(next() * 6)}`, duration: Math.floor(next() * 50),
    }))
    expect(treeOfSpans(spans, 'trace')).toEqual(reference(spans))
  })
  it('keeps a span with no weight out, a span whose parent is missing as a root, and ends on a cycle', () => {
    const cyc: S[] = [{ id: 'a', parent: 'b', name: 'a', duration: 5 }, { id: 'b', parent: 'a', name: 'b', duration: 9 }, { id: 'c', parent: 'gone', name: 'c', duration: 3 }, { id: 'd', name: 'd', duration: 0 }]
    const t = treeOfSpans(cyc, 'trace')
    expect(t.children.map((c) => c.name).sort()).toContain('c')
    expect(t.children.map((c) => c.name)).not.toContain('d')
    expect(t.total).toBeGreaterThan(0)
  })
  it('does not grow with how deep a span stands: a chain of 2 000 is built in well under the flat time times ten', () => {
    const chain: S[] = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, parent: i === 0 ? undefined : `s${i - 1}`, name: `n${i}`, duration: 1000 - Math.min(i, 999) / 2 }))
    const from = performance.now()
    const t = treeOfSpans(chain, 'trace')
    const ms = performance.now() - from
    let depth = 0
    for (let n = t; n.children.length > 0; n = n.children[0]) depth++
    expect(depth).toBe(2000)
    expect(ms).toBeLessThan(150)
  })
})
