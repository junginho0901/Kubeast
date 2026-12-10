import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The hook reads the metrics status only when its link can show: the test runs the real hook in react-dom with no
// DOM and counts the reads.

vi.hoisted(() => {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  const window = Object.assign(new EventTarget(), { document, location: { search: '' }, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

const state = vi.hoisted(() => ({ routes: [] as string[], reads: 0 }))

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ isPlaceholderData: false, data: { prometheus: { enabled: true } } }),
  prometheusReadable: () => true,
}))
vi.mock('@/modules/registry', () => ({
  MODULES: [],
  enabledModules: () => [],
  moduleRoutes: () => state.routes.map((path) => ({ path })),
}))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['console', 'dashboards'] }) }))
vi.mock('@/services/api', () => ({
  api: {
    getPrometheusStatus: async () => {
      state.reads += 1
      return { available: true }
    },
  },
}))

import { useDashboardLink } from './useDashboardLink'

const container = {
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: document, addEventListener() {}, removeEventListener() {}, childNodes: [], firstChild: null,
} as unknown as HTMLElement

let root: Root
let shown: boolean | undefined

function Probe() {
  shown = useDashboardLink()
  return null
}

const mount = async (body: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(container)
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: qc }, body))
  })
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
}

beforeEach(async () => {
  if (root) await act(async () => root.unmount())
  state.reads = 0
  shown = undefined
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('useDashboardLink', () => {
  it('reads no metrics status while no module serves the Metrics route', async () => {
    state.routes = ['', 'monitoring']
    await mount(createElement(Probe))
    expect(state.reads).toBe(0)
    expect(shown).toBe(false)
  })

  it('reads the metrics status once and draws the link while the Metrics route is served', async () => {
    state.routes = ['', 'metrics']
    await mount(createElement(Probe))
    expect(state.reads).toBe(1)
    expect(shown).toBe(true)
  })
})
