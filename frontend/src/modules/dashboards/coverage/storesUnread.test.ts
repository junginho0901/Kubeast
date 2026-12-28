import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const seen = vi.hoisted(() => ({ sources: {} as unknown, layer: vi.fn() }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('react-router-dom', () => ({ Link: 'Link', useNavigate: () => vi.fn(), useSearchParams: () => [new URLSearchParams(), vi.fn()] }))
vi.mock('@tanstack/react-query', () => ({ useQuery: ({ queryKey }: { queryKey: unknown[] }) => (queryKey[0] === 'me' ? { data: { permissions_matrix: { c1: ['resource.pod.read'] }, cluster_namespaces: {} } } : {}) }))
vi.mock('@/services/api', () => ({ api: {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => seen.sources }))
vi.mock('../strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: seen.layer }))

import { obsSourcesOf } from '@/utils/obsSources'
import type { ClusterFeatures } from '@/services/api'
import CoveragePage from './CoveragePage'

// A cluster with no Prometheus whose list of log and trace stores was not read: nothing says there is a source or that
// there is none, and no later answer is on its way, so the screen says the list was not read instead of reading for good.

const draw = (store: Record<string, unknown>) => {
  seen.sources = obsSourcesOf({ cluster: 'c1', features: { prometheus: { enabled: false }, logSearch: store, traceStore: store } as unknown as ClusterFeatures, prometheus: undefined, permissionsReady: true, can: () => true })
  const tree = fakeRender(() => CoveragePage())
  const at = (id: string) => elementsOf(tree, (p) => p['data-testid'] === id || p.testId === id) as Array<{ props: Record<string, unknown> }>
  return at
}

beforeEach(() => {
  fakeUnmount()
  seen.layer.mockReset()
})

describe('the coverage map of a cluster whose list of stores was not read', () => {
  it('says so and does not keep reading, and the chat is told the same', () => {
    const at = draw({ enabled: true, clusters: [], clustersUnread: true })
    expect(at('coverage-waiting')).toHaveLength(0)
    expect(at('coverage-stores-unread')[0]?.props.title).toBe('dashboards.signal.storesUnread')
    expect(seen.layer.mock.calls.at(-1)?.[0]).toMatchObject({ data: { screen: 'coverage', state: 'sources_failed' } })
  })

  it('with a read list says there is no source', () => {
    const at = draw({ enabled: true, clusters: ['other'] })
    expect(at('coverage-off')).toHaveLength(1)
    expect(at('coverage-stores-unread')).toHaveLength(0)
  })
})
