import { afterEach, describe, expect, it, vi } from 'vitest'

// Explore's Cancel button, drawn on the page: it shows while the run is slow, only when the read has a way to cancel, and
// pressing it calls that read's cancel (the page's own line, which the page's other tests do not draw). The page runs in
// react-dom with a few DOM parts (renderTest.ts); what is under it that reads the cluster is replaced.

const read = vi.hoisted(() => ({ value: { loading: true, refreshing: false, cancel: undefined as undefined | (() => void) } }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('../usePanelResult', () => ({ usePanelResult: () => read.value }))
vi.mock('../screenHooks', () => ({ useAfter: (on: boolean) => on, usePageVisible: () => true, useWidth: () => [{ current: null }, 800] }))
vi.mock('../PanelFrame', () => ({ default: () => null }))
vi.mock('./QueryBox', () => ({ default: () => null }))
vi.mock('../ChoicePicker', () => ({ default: () => null }))
vi.mock('./AddToDashboardDialog', () => ({ default: () => null }))
vi.mock('./useCompletionSource', () => ({ useCompletionSource: () => ({}) }))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('../useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false, namespacesOn: () => null }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  const everything = obsSourcesOf({
    cluster: 'kind-a', permissionsReady: true, can: () => false,
    features: { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } } as never,
    prometheus: { available: true } as never,
  })
  return { useObsSources: () => everything }
})

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import ExplorePage from './ExplorePage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const page = async () => {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/?store=prometheus&expr=up'] }, createElement(ExplorePage))))
  return mounted
}

describe('Explore\'s Cancel button', () => {
  it('S5: a slow run with a way to cancel shows it, and pressing it cancels that read', async () => {
    const cancel = vi.fn()
    read.value = { loading: true, refreshing: false, cancel }
    const m = await page()
    expect(m.find('explore-ran')).not.toBeNull()
    await m.click(m.find('explore-cancel'))
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('S5: a run that is not slow, or has nothing to cancel, shows none', async () => {
    read.value = { loading: false, refreshing: false, cancel: () => undefined }
    expect((await page()).find('explore-cancel')).toBeNull()
    await mounted?.unmount()
    read.value = { loading: true, refreshing: false, cancel: undefined }
    expect((await page()).find('explore-cancel')).toBeNull()
  })
})
