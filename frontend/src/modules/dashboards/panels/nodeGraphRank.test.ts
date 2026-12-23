import { describe, expect, it } from 'vitest'

import en from '../locales/en.json'
import ko from '../locales/ko.json'
import { RANK_MAX, rankNodes, rankOffered, type GraphEdge, type GraphNode } from './nodeGraph'

// The ranking of the node graph's boxes: worked out from the graph already drawn, so it adds no read.

const node = (id: string, label = id): GraphNode => ({ id, label, sub: 'workload', health: 'ok', layer: 0, x: 0, y: 0, labels: {}, loose: false })
const edge = (from: string, to: string, requests: number, failing = false): GraphEdge => ({ key: `${from}>${to}`, from, to, requests, ratio: null, p90Ms: null, errors: null, failing, token: 'state-ok', width: 1 }) as unknown as GraphEdge

describe('the ranking of the boxes', () => {
  it('puts the box with the most failing lines first, then the most requests, then the name', () => {
    const nodes = [node('a'), node('b'), node('c'), node('d')]
    const edges = [edge('a', 'b', 100), edge('b', 'c', 10, true), edge('c', 'd', 500), edge('a', 'd', 5)]
    const ranked = rankNodes({ nodes, edges })
    // b and c each have a failing line; c carries more requests; then d (505) before a (105)
    expect(ranked.map((r) => r.id)).toEqual(['c', 'b', 'd', 'a'])
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3, 4])
    expect(ranked[0]).toMatchObject({ failing: 1, requests: 510 })
  })

  it('counts a call to the box itself once and ranks a box with no line last, by name', () => {
    const nodes = [node('z'), node('y'), node('a')]
    const ranked = rankNodes({ nodes, edges: [edge('a', 'a', 7)] })
    expect(ranked.map((r) => r.id)).toEqual(['a', 'y', 'z'])
    expect(ranked[0].requests).toBe(7)
  })

  it('lists at most the given number, and never more than the most', () => {
    const nodes = Array.from({ length: 150 }, (_, i) => node(`n${String(i).padStart(3, '0')}`))
    expect(rankNodes({ nodes, edges: [] }, 10)).toHaveLength(10)
    expect(rankNodes({ nodes, edges: [] })).toHaveLength(RANK_MAX)
    expect(rankNodes({ nodes, edges: [] }, 1000)).toHaveLength(RANK_MAX)
    expect(rankNodes({ nodes, edges: [] }, 0)).toHaveLength(0)
  })

  it('is offered only for a map of the size finding by name is offered at', () => {
    expect(rankOffered(7)).toBe(false)
    expect(rankOffered(8)).toBe(true)
  })

  it('does not change the graph it reads', () => {
    const nodes = [node('b'), node('a')]
    const edges = [edge('a', 'b', 1)]
    rankNodes({ nodes, edges })
    expect(nodes.map((n) => n.id)).toEqual(['b', 'a'])
  })

  it('says the failing count is of lines, not of requests, in both languages', () => {
    // the Korean for "failing line", escaped: Korean is written only in the ko locale
    for (const [graph, word] of [[en.dashboards.lists.graph, 'failing line'], [ko.dashboards.lists.graph, '\uc2e4\ud328\ud55c \uc120']] as const) {
      expect(graph.rank.numbers).toContain(word)
      expect(graph.menu.node).toContain(word)
    }
  })
})
