import { describe, expect, it } from 'vitest'

import type { PodNodeSummary } from '@/services/api'

import { buildClusterViewSnapshot, clusterViewNodesUnreadSnapshot, clusterViewReadText, clusterViewUnreadSnapshot } from './useClusterAIContext'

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

describe('a map that could not be read', () => {
  const say = (_key: string, fallback: string, o?: Record<string, unknown>) => fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k]))
  it('the page says why, and the layer says the same with the status or refusal', () => {
    const failed = { response: { status: 500, data: { detail: 'index not ready' } }, message: 'x' }
    expect(clusterViewReadText(failed, say)).toBe('Could not read the list: index not ready')
    expect(clusterViewUnreadSnapshot(failed, clusterViewReadText(failed, say), 'all')).toMatchObject({
      summary: 'cluster view · Could not read the list: index not ready',
      data: { filters: { namespace: 'all' }, failed: { status: 500, reason: 'index not ready' } },
    })
    const refused = { response: { status: 403, data: { detail: 'pods is forbidden' } }, message: 'x' }
    expect(clusterViewReadText(refused, say)).toContain('permission to view')
    expect(clusterViewUnreadSnapshot(refused, 'x', 'web', 'api').data).toMatchObject({ filters: { namespace: 'web', search: 'api' }, refused: 'pods is forbidden' })
  })
})

describe('a node list that could not be read, beside a map that was', () => {
  it('sends the Pod counts and says the nodes were not read, with no count of nodes', () => {
    const refused = { response: { status: 403, data: { detail: 'forbidden' } }, message: 'x' }
    const snap = clusterViewNodesUnreadSnapshot(summary, refused, 'You do not have permission', 'all')
    expect(snap.summary).toBe('cluster view · Pod: 12 · nodes: You do not have permission')
    expect(snap.data).toMatchObject({ nodes_refused: 'forbidden', stats: { total_pods: 12, warning_pods: 2, error_pods: 1 } })
    expect(snap.data.stats).not.toHaveProperty('total_nodes')
    const failed = { response: { status: 502, data: { detail: 'no answer' } }, message: 'x' }
    expect(clusterViewNodesUnreadSnapshot(summary, failed, 'x', 'web', 'api').data).toMatchObject({
      filters: { namespace: 'web', search: 'api' }, nodes_failed: { status: 502, reason: 'no answer' }, stats: { matched_pods: 5 },
    })
  })

  it('sends nothing while the first reads are on their way', () => {
    expect(buildClusterViewSnapshot({ nodes: undefined, summary, selectedNamespace: 'all' })).toBeNull()
    expect(buildClusterViewSnapshot({ nodes: undefined, summary: undefined, selectedNamespace: 'all' })).toBeNull()
  })
})
