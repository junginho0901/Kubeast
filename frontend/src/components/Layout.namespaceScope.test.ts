import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import Layout from './Layout'
import ConfirmProvider from './ConfirmProvider'
import { PageContextProvider } from './PageContextProvider'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import { enforceTokenBudget } from '@/utils/aiContext/tokenBudget'

// The lists say "all namespaces" and count what they hold: for a namespace-limited person those are their namespaces
// only, and Layout tells the floating chat so once for every screen.
type Layer = { source?: string; part?: boolean; summary: string; data?: Record<string, unknown> }
const told: Layer[] = []
const deps: Record<string, unknown[]> = {}
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null, on: unknown[]) => { if (input) { told.push(input); deps[input.source ?? ''] = on } } }))

function scopeLayer(namespaces?: string[], cluster = 'self') {
  told.length = 0
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], {
    id: 'u1', name: 'u1', role: { id: 2, name: 'Member', permissions: [] }, created_at: '', updated_at: '',
    permissions_matrix: { [cluster]: ['resource.objects.read'] },
    ...(namespaces ? { cluster_namespaces: { [cluster]: namespaces } } : {}),
  })
  qc.setQueryData(['clusters-accessible'], [{ id: cluster, display_name: cluster }])
  renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [`/?cluster=${cluster}`] },
    createElement(QueryClientProvider, { client: qc },
      createElement(PageContextProvider, null, createElement(ConfirmProvider, null,
        createElement(ClusterProvider, null,
          createElement(Routes, null, createElement(Route, { path: '/', element: createElement(Layout) }))))))))
  return told.find((l) => l.source === 'NamespaceScope')
}

describe("a namespace-limited person's screens in the floating chat", () => {
  it('names the namespaces the lists and counts cover, and the cluster it is about', () => {
    const layer = scopeLayer(['team-a', 'team-b'])
    expect(layer?.part).toBe(true)
    expect(layer?.summary).toContain('on cluster "self"')
    expect(layer?.data).toEqual({ cluster: 'self', visible_namespaces: ['team-a', 'team-b'] })
  })

  it('tells the chat again when the cluster changes, the namespaces the same', () => {
    scopeLayer(['team-a'])
    expect(deps.NamespaceScope).toContain('self')
  })

  it('keeps what it means after the summary limit, however many namespaces', () => {
    const names = Array.from({ length: 20 }, (_, i) => `team-checkout-prod-${String(i).padStart(2, '0')}`)
    const sent = enforceTokenBudget(scopeLayer(names) as never)
    expect(sent.summary).toContain('not the whole cluster')
    expect(sent.summary).toContain('on cluster "self"')
    expect(sent.summary).toContain('This says nothing about other clusters.')
    expect(sent.summary).toContain('a namespace the cluster refuses may be left out without a word')
    expect(sent.data?.visible_namespaces).toEqual(names)
  })

  it('keeps every sentence with a long cluster name', () => {
    const name = 'c'.repeat(60)
    const sent = enforceTokenBudget(scopeLayer(['team-a'], name) as never)
    expect(sent.summary).toContain('a namespace the cluster refuses may be left out without a word')
    expect(sent.summary).toContain('This says nothing about other clusters.')
  })

  it('adds nothing for a person who is not limited', () => {
    expect(scopeLayer()).toBeUndefined()
    expect(scopeLayer([])).toBeUndefined()
  })
})
