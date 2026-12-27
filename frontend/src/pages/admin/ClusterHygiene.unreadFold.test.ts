import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The long list of unread lists is folded again when another cluster is picked.

await vi.hoisted(async () => {
  (await import('@/testing/fakeDom')).installFakeDom()
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  // the table's fit sets a property on the body's style, which the fake node has as a plain object
  const doc = globalThis.document as unknown as { createElement: (tag: string) => { style: Record<string, unknown> } }
  const make = doc.createElement
  doc.createElement = (tag) => { const node = make(tag); Object.assign(node.style, { setProperty: () => {}, removeProperty: () => {} }); return node }
})
const shown = vi.hoisted(() => ({ cluster: null as null | ((v: string) => void) }))
vi.mock('@/components/ui/Select', () => ({
  default: (props: { testId?: string; onChange: (v: string) => void }) => { if (props.testId === 'hygiene-cluster') shown.cluster = props.onChange; return null },
}))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import en from '@/i18n/locales/en.json'
import { byTestId, propsOf, type FakeNode } from '@/testing/fakeDom'
import ClusterHygiene from './ClusterHygiene'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

let root: Root | undefined
afterEach(async () => { await act(async () => { root?.unmount() }) })

const answer = (cluster: string) => ({
  cluster, interval_days: 30, last_review: null, next_due: null, due: false,
  report: {
    generated_at: '2026-11-15T00:00:00Z', excluded_namespaces: [], counts: { critical: 0, warning: 0, info: 0, exempt: 0 },
    checks: [], findings: [], collectors: ['pods', 'namespaces', 'roles', 'nodes'].map((what) => ({ what, error: 'forbidden' })),
  },
})

describe('the folded list of unread lists', () => {
  it('is folded again for another cluster', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    qc.setQueryData(['clusters', 'all', true], [{ id: 'c1', display_name: 'c1' }, { id: 'c2', display_name: 'c2' }])
    for (const c of ['c1', 'c2']) qc.setQueryData(['hygiene', c, 'report'], answer(c))
    const container = document.createElement('div')
    root = createRoot(container as unknown as Element)
    await act(async () => {
      root!.render(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ClusterHygiene)))))
    })
    const more = () => byTestId(container as unknown as FakeNode, 'hygiene-collectors-more')!
    await act(async () => { (propsOf(more()).onClick as () => void)() })
    expect(propsOf(more())['aria-expanded']).toBe(true)
    await act(async () => { shown.cluster!('c2') })
    expect(propsOf(more())['aria-expanded']).toBe(false)
  })
})
