import { act, createElement } from 'react'
import { environmentManager, focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Each read of a cluster's features asks again by itself while the list of stores is not read, until it is refused.

const features = vi.hoisted(() => vi.fn())
vi.mock('@/services/api', async (orig) => { const real = await orig<typeof import('@/services/api')>(); return { ...real, api: { ...real.api, getClusterFeatures: features } } })
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: { a: [] }, namespacesOn: () => [] }) }))

import { mount, type Mounted } from '@/testing/renderTest'
import { ClusterContext } from '@/contexts/ClusterContext'
import { useObsSources } from '@/hooks/useObsSources'
import { useLogStore } from './useLogStore'
import { useTraceStore } from './useTraceStore'

const unread = { prometheus: { enabled: false }, logSearch: { enabled: true, clusters: [], clustersUnread: true }, traceStore: { enabled: true, clusters: [], clustersUnread: true } }
let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null; vi.useRealTimers(); features.mockReset() })

async function open(use: () => unknown) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  environmentManager.setIsServer(() => false)
  focusManager.setFocused(true)
  const Read = () => { use(); return null }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  m = await mount(createElement(QueryClientProvider, { client: qc },
    createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } as never }, createElement(Read))))
  await m.settle()
}
const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }); await m!.settle() }

describe.each([
  ['useObsSources', () => useObsSources()],
  ['useLogStore', () => useLogStore()],
  ['useTraceStore', () => useTraceStore()],
])('%s', (_, use) => {
  it('reads an unread list again after 30 s, and no more once refused', async () => {
    features.mockResolvedValue(unread)
    await open(use)
    await pass(31_000)
    expect(features).toHaveBeenCalledTimes(2)
    features.mockRejectedValue(Object.assign(new Error('refused'), { response: { status: 403 } }))
    await pass(31_000)
    expect(features).toHaveBeenCalledTimes(3)
    await pass(95_000)
    expect(features).toHaveBeenCalledTimes(3)
  })
})
