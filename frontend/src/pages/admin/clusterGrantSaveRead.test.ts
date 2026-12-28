import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { ClusterMeta } from '@/services/api/clusters'
import ClusterAccessModal from './ClusterAccessModal'
import ClusterRoleMatrix from './ClusterRoleMatrix'

// A change of role alone sends the grant's namespaces again. While the grants are read, the screen holds none or the old
// ones: what is sent comes from the read that answered, or a limit is lifted.

const t = vi.hoisted(() => ({ cached: [] as unknown[], answered: [] as unknown[], put: [] as unknown[][], sent: [] as Promise<unknown>[] }))

vi.mock('react', async (real) => ({ ...await real<typeof import('react')>(), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'user-cluster-grants' || queryKey[0] === 'cluster-user-roles' ? t.cached
      : queryKey[0] === 'user-cluster-roles' ? { c1: 'Read' }
        : queryKey[0] === 'clusters-all' ? [{ id: 'c1', display_name: 'One' }] : undefined,
    error: null, isLoading: false, isFetching: false,
  }),
  // a cached read waits while offline: a save must not go through it
  useQueryClient: () => ({ fetchQuery: () => new Promise(() => {}), invalidateQueries: () => {} }),
  useMutation: (o: { mutationFn: (v: unknown) => Promise<unknown> }) => ({ isPending: false, mutate: (v: unknown) => { t.sent.push(o.mutationFn(v)) } }),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/services/api', () => ({
  api: {
    getUserClusterGrants: async () => t.answered,
    getClusterUserRoles: async () => t.answered,
    setUserClusterRole: async (...args: unknown[]) => { t.put.push(args); return {} },
  },
}))

const change = async (tree: unknown, testId: string) => {
  const [select] = elementsOf(tree, (p) => p.testId === testId)
  ;(select.props.onChange as (v: string) => void)('Write')
  await new Promise((done) => setTimeout(done))
  await Promise.all(t.sent)
}

beforeEach(() => {
  fakeUnmount()
  t.put = []
  t.sent = []
})

describe('a role change while the grants are read', () => {
  it('keeps the limit in the user\'s Cluster access', async () => {
    t.cached = []
    t.answered = [{ cluster_id: 'c1', role: 'Read', namespaces: ['a'] }]
    await change(fakeRender(() => ClusterRoleMatrix({ userID: 'u', canEdit: true })), 'cluster-role-c1')
    expect(t.put).toEqual([['u', 'c1', 'Write', ['a']]])
  })

  it('keeps the limit in the cluster\'s access window', async () => {
    t.cached = [{ user_id: 'u', name: 'u', email: 'u@x', role: 'Read' }]
    t.answered = [{ user_id: 'u', name: 'u', email: 'u@x', role: 'Read', namespaces: ['a'] }]
    const tree = fakeRender(() => ClusterAccessModal({ cluster: { id: 'c1', display_name: 'One' } as ClusterMeta, onClose: () => {} }))
    // the rows are drawn through the pager's render prop
    const [pages] = elementsOf(tree, (p) => typeof p.children === 'function' && Array.isArray(p.items))
    const page = (pages.props.children as (items: unknown, nav: unknown) => unknown)(pages.props.items, null)
    await change(page, 'cluster-access-role-u')
    expect(t.put).toEqual([['u', 'c1', 'Write', ['a']]])
  })
})
