import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NodeBox } from './PodNodeGrid'
import { PodDetailTabBody } from './PodDetailTabBody'

// A Node box whose read again failed says so over the Pods it holds; the pod window's Manifest tab says a failed read.

const tr = (_k: string, fallback: string, o?: Record<string, unknown>) => fallback.replace(/\{\{(\w+)\}\}/g, (_, n) => String(o?.[n] ?? ''))
const q = vi.hoisted(() => ({ value: {} as Record<string, unknown>, tab: 'manifest' }))
type Layer = { source?: string; summary?: string; data?: Record<string, unknown> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))
vi.mock('@tanstack/react-query', async (orig) => ({ ...(await orig<typeof import('@tanstack/react-query')>()), useQuery: () => q.value, useQueryClient: () => ({}) }))
vi.mock('@/services/useKubeWatchList', async (orig) => ({ ...(await orig<typeof import('@/services/useKubeWatchList')>()), useKubeWatchList: () => {} }))
vi.mock('@/hooks/useWritesRefused', () => ({ useWritesRefusedIn: () => () => false }))
vi.mock('./ClusterViewContext', () => ({
  useClusterView: () => ({ tr, emptyValue: '-', selectedNamespace: 'all', searchQuery: '', deletingPods: new Map(), nodeView: null, selectedPod: { name: 'p', namespace: 'web' }, activeTab: q.tab, showExec: false }),
}))

beforeEach(() => { layers.length = 0; q.tab = 'manifest' })
const err = (status: number, detail: string) => ({ response: { status, data: { detail } }, message: 'x' })
const entry = { node: 'n1', label: 'n1', counts: { node: 'n1', total: 0, ok: 0, warn: 0, error: 0 } }
const box = (v: Record<string, unknown>, mode: 'preview' | 'all' = 'all') => {
  q.value = { data: [], error: null, refetch: () => {}, dataUpdatedAt: 1000, errorUpdatedAt: 2000, ...v }
  return renderToStaticMarkup(createElement(NodeBox, { entry, canDeletePod: false, mode }))
}

describe('a Node box whose read again failed', () => {
  it('says so over what it holds, in both views, and to the chat', () => {
    for (const mode of ['preview', 'all'] as const) {
      const html = box({ error: err(500, 'pods timed out') }, mode)
      expect(html).toContain('describe-stale')
      expect(html).toContain('cluster-view-node-pods-retry')
    }
    expect(layers.some((l) => l.source === 'DescribeStale' && l.data?.reason === 'pods timed out')).toBe(true)
  })
  it('offers no read again when refused, and says nothing when the read was fine', () => {
    expect(box({ error: err(403, 'pods is forbidden') })).not.toContain('cluster-view-node-pods-retry')
    expect(box({})).not.toContain('describe-stale')
  })
})

describe('the Manifest tab', () => {
  const body = (manifestError?: unknown) => renderToStaticMarkup(createElement(PodDetailTabBody, { manifest: undefined, manifestError, describeData: undefined }))
  it('says a failed read instead of loading for ever', () => {
    const html = body(err(403, 'pods "p" is forbidden'))
    expect(html).toContain('describe-failed')
    expect(layers.find((l) => l.source === 'DescribeFailure')?.data?.reason).toBe('pods "p" is forbidden')
    expect(html).not.toContain('Loading')
  })
  it('is loading while the read is on its way', () => {
    expect(body()).toContain('Loading')
  })
})
