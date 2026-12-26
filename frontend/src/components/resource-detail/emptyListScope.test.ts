import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@/i18n'
import { PageContextProvider } from '@/components/PageContextProvider'
import DeviceClassInfo from './DeviceClassInfo'
import CustomResourceInstanceInfo from './CustomResourceInstanceInfo'
import ResourceSliceInfo from './ResourceSliceInfo'

// A namespace-limited person's lists hold their namespaces only: an empty one says so, not "none in the cluster".
const me = vi.hoisted(() => ({ namespaces: null as string[] | null }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, clusterNamespaces: me.namespaces }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/services/useWatchChanges', () => ({ useWatchChanges: () => undefined, LIVE_ROWS_MAX: 500 }))
vi.mock('./useDrawerFollowsEvents', () => ({ useDrawerFollowsEvents: () => {} }))

function draw(Info: ComponentType<any>, props: Record<string, unknown>, reads: Array<[unknown[], unknown]>): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  for (const [key, data] of reads) qc.setQueryData(key, data)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(PageContextProvider, null, createElement(Info, props)))))
}

const deviceClass = () => draw(DeviceClassInfo, { name: 'gpu' }, [[['deviceclass-describe', 'gpu'], { name: 'gpu', used_by: [] }]])
const instance = (namespace?: string) => draw(CustomResourceInstanceInfo, { name: 'one', namespace, rawJson: { kind: 'Widget', group: 'x.io', version: 'v1', crd_name: 'widgets.x.io' } }, [
  [['cr-instance-describe', 'x.io', 'v1', 'widgets', namespace ?? '-', 'one'], { kind: 'Widget', name: 'one', namespace }],
  [['cri-peer', 'x.io', 'v1', 'widgets'], []],
])

const slice = () => draw(ResourceSliceInfo, { name: 's1' }, [[['resourceslice-describe', 's1'], { name: 's1', allocations: [] }]])

beforeEach(() => { me.namespaces = null })

describe('an empty list in a drawer', () => {
  it('says the cluster for a person who is not limited', () => {
    expect(deviceClass()).toContain('No ResourceClaim in the cluster references this DeviceClass.')
    expect(instance('team-a')).toContain('No other instance of Widget in the cluster.')
    expect(slice()).toContain('No ResourceClaim currently allocates a device from this slice.')
  })

  it('says the namespaces they see for a namespace-limited person', () => {
    me.namespaces = ['team-a']
    expect(deviceClass()).toContain('No ResourceClaim in the namespaces you see references this DeviceClass.')
    expect(instance('team-a')).toContain('No other instance of Widget in the namespaces you see.')
    expect(slice()).toContain('No ResourceClaim in the namespaces you see currently allocates a device from this slice.')
  })

  it('a cluster-scoped instance is not held to namespaces', () => {
    me.namespaces = ['team-a']
    expect(instance()).toContain('No other instance of Widget in the cluster.')
  })
})
