import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ClusterViewBody } from './ClusterViewBody'

// A Cluster View whose pods' map or node list could not be read says so on the page (never "No pods found"), and the
// floating chat is told the same with the status or refusal and the reason.

const tr = (_k: string, fallback: string, o?: Record<string, any>) => fallback.replace(/\{\{(\w+)\}\}/g, (_, n) => String(o?.[n] ?? ''))
const q = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
type Layer = { summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useCanCreate', () => ({ useCanExecPod: () => true }))
vi.mock('./ClusterViewContext', () => ({
  useClusterView: () => ({ tr, selectedNamespace: 'all', searchQuery: '', selectedPod: null, podContextMenu: null, activeTab: 'summary' }),
}))
vi.mock('./hooks/useClusterPodsQuery', () => ({ useClusterPodsQuery: () => q.value }))
vi.mock('./hooks/usePodDetailQueries', () => ({ usePodDetailQueries: () => ({}) }))
vi.mock('./hooks/useClusterDerived', () => ({ useClusterDerived: () => [] }))
vi.mock('./hooks/useClusterEffects', () => ({ useClusterEffects: () => {} }))
vi.mock('./hooks/usePodDelete', () => ({ usePodDelete: () => ({ handleDeletePod: () => {} }) }))
vi.mock('./podDetailRead', () => ({ openPodWindow: () => {}, podReadState: () => null, usePodDetailRead: () => {} }))
vi.mock('./ClusterViewHeader', () => ({ ClusterViewHeader: () => null }))
vi.mock('./PodNodeGrid', () => ({ PodNodeGrid: () => 'GRID' }))
vi.mock('./PodContextMenu', () => ({ PodContextMenu: () => null }))
vi.mock('./PodDetailModal', () => ({ PodDetailModal: () => null }))
vi.mock('./PodDeleteModal', () => ({ PodDeleteModal: () => null }))

beforeEach(() => { layers.length = 0 })
const err = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })
const summary = { nodes: [{ node: 'n1', total: 2, ok: 2, warn: 0, error: 0 }], total: 2, all: 2, revision: 'r', source: 'index' }
const draw = (v: Record<string, unknown>) => { q.value = { namespaces: [], summary: undefined, nodes: undefined, isLoading: false, summaryReadError: null, nodesReadError: null, ...v }; return renderToStaticMarkup(createElement(ClusterViewBody)) }

describe('Cluster View read failure', () => {
  it('a map that failed is a failure card and a failed layer, not an empty grid', () => {
    const html = draw({ summaryReadError: err(500, 'index not ready') })
    expect(html).toContain('cluster-view-read-error')
    expect(html).not.toContain('GRID')
    expect(layers.at(-1)?.summary).toContain('Could not read the list: index not ready')
    expect(layers.at(-1)?.data).toMatchObject({ failed: { status: 500, reason: 'index not ready' } })
  })

  it('a refused map says refused', () => {
    const html = draw({ summaryReadError: err(403, 'pods is forbidden') })
    expect(html).toContain('cluster-view-forbidden')
    expect(layers.at(-1)?.data).toMatchObject({ refused: 'pods is forbidden' })
  })

  it('a node list that failed keeps the grid, adds one line and tells the chat', () => {
    const html = draw({ summary, nodesReadError: err(500, 'nodes timed out') })
    expect(html).toContain('GRID')
    expect(html).toContain('cluster-view-nodes-failed')
    expect(html).toContain('Could not read the node list: nodes timed out')
    expect(layers.at(-1)?.data).toMatchObject({ stats: { total_pods: 2, warning_pods: 0, error_pods: 0 }, nodes_failed: { status: 500, reason: 'nodes timed out' } })
  })

  it('a refused node list says refused', () => {
    const html = draw({ summary, nodesReadError: err(403, 'nodes is forbidden') })
    expect(html).toContain('cluster-view-nodes-forbidden')
    expect(layers.at(-1)?.data).toMatchObject({ nodes_refused: 'nodes is forbidden' })
  })
  it('a first read that failed offers to read again', () => {
    expect(draw({ summaryReadError: err(500, 'index not ready') })).toContain('cluster-view-read-retry')
    expect(draw({ summaryReadError: err(403, 'pods is forbidden') })).not.toContain('cluster-view-read-retry')
  })

  it('a read again that failed while the map is held keeps the grid and says so', () => {
    const html = draw({ summary, readAgainFailed: { reason: 'index not ready', at: new Date(1).toISOString() } })
    expect(html).toContain('GRID')
    expect(html).toContain('refresh-failed')
    expect(layers.some((l) => (l as { source?: string }).source === 'RefreshFailure' && l.data?.reason === 'index not ready')).toBe(true)
  })

  it('the node list failure names the list and the layer keeps the pod problems', () => {
    const withProblems = { ...summary, nodes: [{ node: 'n1', total: 2, ok: 0, warn: 1, error: 1 }] }
    draw({ summary: withProblems, nodesReadError: err(500, 'nodes timed out') })
    expect(layers.at(-1)?.summary).toContain('Could not read the node list: nodes timed out')
    expect(layers.at(-1)?.data).toMatchObject({ stats: { warning_pods: 1, error_pods: 1 } })
  })
})
