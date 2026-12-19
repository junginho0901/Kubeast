import { describe, expect, it } from 'vitest'

import type { PodNodeSummary } from '@/services/api'

import { buildClusterViewSnapshot } from './useClusterAIContext'

// What the floating chat is told about Cluster View: a node is ready as kubectl prints it (the first part of STATUS),
// and while the map is searched its counts are of the pods found, next to the whole.

const nodes = ['Ready', 'NotReady', 'Unknown', 'Ready,SchedulingDisabled', 'NotReady,SchedulingDisabled'].map((status, i) => ({ name: `n${i}`, status }))
const summary: PodNodeSummary = {
  nodes: [
    { node: 'n0', total: 4, ok: 2, warn: 1, error: 1 },
    { node: '', total: 1, ok: 0, warn: 1, error: 0 },
  ],
  total: 5,
  all: 12,
  revision: 'r1',
  source: 'index',
}

describe('buildClusterViewSnapshot', () => {
  it('counts the nodes whose STATUS starts with Ready as ready, and the cordoned ones, naming both', () => {
    const snap = buildClusterViewSnapshot({ nodes, summary, selectedNamespace: 'all' })!
    expect(snap.data.stats).toMatchObject({ total_nodes: 5, ready_nodes: 2, cordoned_nodes: 2, total_pods: 12, warning_pods: 2, error_pods: 1 })
    expect(snap.summary).toContain('⚠️ cluster view · nodes: 5 (Ready 2, SchedulingDisabled 2), Pod: 12 (errors 1, warnings 2)')
    expect({ notReady: snap.data.nodes_not_ready, cordoned: snap.data.nodes_cordoned }).toEqual({ notReady: ['n1', 'n2', 'n4'], cordoned: ['n3', 'n4'] })
  })

  it('follows the live node list: a node turning NotReady, a node added and one removed change the counts', () => {
    const ready = [{ name: 'a', status: 'Ready' }, { name: 'b', status: 'Ready' }]
    const before = buildClusterViewSnapshot({ nodes: ready, summary, selectedNamespace: 'all' })!
    expect({ stats: before.data.stats, notReady: before.data.nodes_not_ready, summary: before.summary.includes('nodes: 2 (Ready 2)') }).toMatchObject({
      stats: { total_nodes: 2, ready_nodes: 2, cordoned_nodes: 0 }, notReady: undefined, summary: true,
    })
    const turned = buildClusterViewSnapshot({ nodes: [{ name: 'a', status: 'Ready' }, { name: 'b', status: 'NotReady' }, { name: 'c', status: 'Ready,SchedulingDisabled' }], summary, selectedNamespace: 'all' })!
    expect({ stats: turned.data.stats, notReady: turned.data.nodes_not_ready, cordoned: turned.data.nodes_cordoned }).toMatchObject({
      stats: { total_nodes: 3, ready_nodes: 2, cordoned_nodes: 1 }, notReady: ['b'], cordoned: ['c'],
    })
    const removed = buildClusterViewSnapshot({ nodes: [{ name: 'a', status: 'Ready' }], summary, selectedNamespace: 'all' })!
    expect(removed.data.stats).toMatchObject({ total_nodes: 1, ready_nodes: 1, cordoned_nodes: 0 })
  })

  it('names the search and the pods it found, which the warnings and errors count', () => {
    const snap = buildClusterViewSnapshot({ nodes, summary, selectedNamespace: 'all', search: 'web' })!
    expect(snap.data.filters).toEqual({ namespace: 'all', search: 'web' })
    expect(snap.data.stats).toMatchObject({ total_pods: 12, matched_pods: 5, warning_pods: 2, error_pods: 1 })
    expect(snap.summary).toContain("⚠️ cluster view · nodes: 5 (Ready 2, SchedulingDisabled 2), Pod: 12 · search 'web' matches: 5 (errors 1, warnings 2)")
  })

  it('without a search there is no matched count', () => {
    const snap = buildClusterViewSnapshot({ nodes, summary, selectedNamespace: 'e2e' })!
    expect(snap.data.filters).toEqual({ namespace: 'e2e' })
    expect(snap.data.stats).not.toHaveProperty('matched_pods')
    expect(snap.data.pods_by_node).toEqual({ n0: 4, unscheduled: 1 })
  })
})

describe('the Cluster View snapshot without a node map', () => {
  const err = (status: number, detail: string) => Object.assign(new Error(detail), { response: { status, data: { detail } } })
  it('says a map read that did not answer failed, with its reason', () => {
    const snap = buildClusterViewSnapshot({ nodes: [], summary: undefined, selectedNamespace: 'all', summaryError: err(502, 'the cluster did not answer') })!
    expect(snap.data).toEqual({ map_failed: { status: 502, reason: 'the cluster did not answer' } })
    expect(snap.summary).toContain('could not be made')
  })
  it('says a refused map read was refused', () => {
    const snap = buildClusterViewSnapshot({ nodes: [], summary: undefined, selectedNamespace: 'all', summaryError: err(403, 'forbidden') })!
    expect(snap.data).toEqual({ map_refused: 'forbidden' })
  })
  it('sends nothing while the first read is on its way', () => {
    expect(buildClusterViewSnapshot({ nodes: undefined, summary: undefined, selectedNamespace: 'all' })).toBeNull()
  })
})

describe('the Cluster View snapshot when the node list could not be read', () => {
  it('sends the map and says the nodes were not read', () => {
    const err = Object.assign(new Error('forbidden'), { response: { status: 403, data: { detail: 'forbidden' } } })
    const snap = buildClusterViewSnapshot({ nodes: undefined, summary, selectedNamespace: 'all', nodesError: err })!
    expect(snap).not.toBeNull()
    expect(snap.data.nodes_refused).toBe('forbidden')
    expect((snap.data.stats as Record<string, unknown>).total_pods).toBe(summary.all)
    expect(snap.summary).not.toContain('nodes: 0')
  })
  it('sends nothing about nodes while their first read is on its way', () => {
    const snap = buildClusterViewSnapshot({ nodes: undefined, summary, selectedNamespace: 'all' })
    expect(snap === null || snap.data.nodes_refused === undefined).toBe(true)
  })
})
