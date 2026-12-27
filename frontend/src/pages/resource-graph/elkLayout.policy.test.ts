import { describe, expect, it, vi } from 'vitest'
import type { Edge, Node } from '@xyflow/react'

const given = vi.hoisted(() => [] as { edges?: unknown[]; children?: { edges?: unknown[] }[] }[])
vi.mock('elkjs/lib/elk.bundled.js', () => ({ default: class { layout(g: { children?: unknown[] }) { given.push(g as never); return Promise.resolve({ children: [], edges: [] }) } } }))

import { buildLaidOut, placeElk, wideLines } from './elkLayout'

// A NetworkPolicy that selects every pod draws one line a pod, and laying those out froze the screen: the layout is not
// given them, and they are still drawn.
const nodes = ['svc', 'pod', 'np'].map((id) => ({ id, position: { x: 0, y: 0 }, data: {} })) as Node[]
const edges: Edge[] = [{ id: 'e-0', source: 'svc', target: 'pod' }, { id: 'e-1', source: 'np', target: 'pod', data: { unplaced: true } }]
const data = { nodes: nodes.map((n) => ({ id: n.id, kind: 'Pod', name: n.id, namespace: 'shop', status: '' })), edges: [] }
const lines = (g: (typeof given)[number]) => [...(g.edges ?? []), ...(g.children ?? []).flatMap((c) => c.edges ?? [])].length

describe('layout and NetworkPolicy lines', () => {
  it('lays out the first ten lines of each policy', () => {
    const unplaced = wideLines()
    const of = (source: string, n: number, type = 'network_policy') => Array.from({ length: n }, () => unplaced({ type, source, target: 'pod' })).filter(Boolean).length
    expect([of('app-a', 10), of('app-b', 3), of('default-deny', 25), of('svc', 25, 'selects')]).toEqual([0, 0, 15, 0])
  })

  // one wildcard Secret for every Ingress: 100 apps of 3 took 17 s to lay out
  it('lays out the first ten lines to each TLS Secret', () => {
    const unplaced = wideLines()
    const to = (target: string, n: number) => Array.from({ length: n }, (_, i) => unplaced({ type: 'tls', source: `ing-${target}-${i}`, target })).filter(Boolean).length
    expect([to('wildcard', 25), to('own', 1), to('other', 11)]).toEqual([15, 0, 1])
  })

  it.each([['none', false], ['namespace', false], ['namespace', true], ['none', true]] as const)('groupBy %s routed %s: only the other line is laid out', async (groupBy, routed) => {
    given.length = 0
    const placement = await placeElk(nodes, edges, groupBy, data, { routed })
    expect(lines(given[0])).toBe(1)
    expect(buildLaidOut(nodes, edges, placement, groupBy, { routed }).edges.map((e) => e.id)).toEqual(['e-0', 'e-1'])
  })
})
