import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'
import type { ClusterMeta } from '@/services/api/clusters'
import ClusterAccessModal from './ClusterAccessModal'
import ClusterRoleMatrix from './ClusterRoleMatrix'

// A change of the namespaces alone sends the grant's role, and a row's change is of a grant that is still there: both go
// by the read made for the save, so a role lowered or removed since the screen was drawn does not come back.

const t = vi.hoisted(() => ({ shown: 'Write' as string, answered: [] as unknown[], offline: false, put: [] as unknown[][], sent: [] as Promise<unknown>[] }))

vi.mock('react', async (real) => ({ ...await real<typeof import('react')>(), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'user-cluster-grants' ? (t.shown ? [{ cluster_id: 'c1', role: t.shown }] : [])
      : queryKey[0] === 'cluster-user-roles' ? (t.shown ? [{ user_id: 'u', name: 'u', email: 'u@x', role: t.shown }] : [])
        : queryKey[0] === 'user-cluster-roles' ? (t.shown ? { c1: t.shown } : {})
          : queryKey[0] === 'clusters-all' ? [{ id: 'c1', display_name: 'One' }] : undefined,
    error: null, isLoading: false,
  }),
  // a cached read waits while offline: a save must not go through it
  useQueryClient: () => ({ fetchQuery: () => new Promise(() => {}), invalidateQueries: () => {} }),
  useMutation: (o: { mutationFn: (v: unknown) => Promise<unknown>; onError?: (e: unknown) => void }) => ({
    isPending: false, mutate: (v: unknown) => { t.sent.push(o.mutationFn(v).catch((e) => o.onError?.(e))) },
  }),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => String(o?.defaultValue ?? k).replace(/\{\{(\w+)\}\}/g, (_, n) => String(o?.[n])) }),
}))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/services/api', () => {
  const read = async () => {
    if (t.offline) throw new Error('Network Error')
    return t.answered
  }
  return {
    api: {
      getUserClusterGrants: read,
      getClusterUserRoles: read,
      setUserClusterRole: async (...args: unknown[]) => { t.put.push(args); return {} },
    },
  }
})

const settle = async () => {
  await new Promise((done) => setTimeout(done))
  await Promise.all(t.sent)
}
const matrix = () => fakeRender(() => ClusterRoleMatrix({ userID: 'u', canEdit: true }))
const modal = () => fakeRender(() => ClusterAccessModal({ cluster: { id: 'c1', display_name: 'One' } as ClusterMeta, onClose: () => {} }))
// the window's rows are drawn through the pager's render prop
const row = (testId: string) => {
  const [pages] = elementsOf(modal(), (p) => typeof p.children === 'function' && Array.isArray(p.items))
  const page = (pages.props.children as (items: unknown, nav: unknown) => unknown)(pages.props.items, null)
  return elementsOf(page, (p) => p.testId === testId)[0]
}
const addInWindow = (userId: string) => {
  ;(one(modal(), 'cluster-access-add-user').props.onChange as (v: string) => void)(userId)
  const [add] = elementsOf(modal(), (p) => p['data-testid'] === 'cluster-access-add-btn')
  ;(add.props.onClick as () => void)()
}
const one = (tree: unknown, testId: string) => elementsOf(tree, (p) => p.testId === testId)[0]
const refusal = (tree: unknown, testId: string) => textsOf(elementsOf(tree, (p) => p['data-testid'] === testId)).join('')

beforeEach(() => {
  fakeUnmount()
  Object.assign(t, { shown: 'Write', answered: [], offline: false, put: [], sent: [] })
})

const screens = {
  "the user's Cluster access": {
    namespaces: () => (one(matrix(), 'cluster-role-c1-namespaces').props.onCommit as (v: string[]) => void)(['a']),
    role: () => (one(matrix(), 'cluster-role-c1').props.onChange as (v: string) => void)('Admin'),
    refused: () => refusal(matrix(), 'cluster-role-matrix-refusal'),
  },
  "the cluster's access window": {
    namespaces: () => (row('cluster-access-namespaces-u').props.onCommit as (v: string[]) => void)(['a']),
    role: () => (row('cluster-access-role-u').props.onChange as (v: string) => void)('Admin'),
    refused: () => refusal(modal(), 'cluster-access-refusal'),
  },
}

describe.each(Object.entries(screens))('a save in %s', (_, screen) => {
  it('of the namespaces alone sends the role the grant has now, not the one on screen', async () => {
    t.answered = [{ cluster_id: 'c1', user_id: 'u', role: 'Read' }]
    screen.namespaces()
    await settle()
    expect(t.put).toEqual([['u', 'c1', 'Read', ['a']]])
  })

  it.each(['namespaces', 'role'] as const)('of the %s while offline fails at once, says why and sends nothing', async (what) => {
    t.offline = true
    screen[what]()
    await settle()
    expect(t.put).toEqual([])
    expect(screen.refused()).toContain('Network Error')
  })

  it.each(['namespaces', 'role'] as const)('of the %s of a grant removed since sends nothing and says why', async (what) => {
    screen[what]()
    // the row stays drawn until the screen reads again
    await settle()
    expect(t.put).toEqual([])
    expect(screen.refused()).toContain('no longer has a role on this cluster')
  })
})

describe('a new grant', () => {
  it('is saved from a row without a role', async () => {
    t.shown = ''
    ;(one(matrix(), 'cluster-role-c1').props.onChange as (v: string) => void)('Read')
    await settle()
    expect(t.put).toEqual([['u', 'c1', 'Read', undefined]])
  })

  it('is saved by the window\'s Add', async () => {
    t.shown = ''
    addInWindow('u2')
    await settle()
    expect(t.put).toEqual([['u2', 'c1', 'Read', []]])
  })
})

describe('a row without a role over a grant the screen does not show', () => {
  it.each([['limited', ['a']], ['for the whole cluster', undefined]])('sends nothing when the grant is %s, and says why', async (_, namespaces) => {
    t.shown = ''
    t.answered = [{ cluster_id: 'c1', role: 'Read', namespaces }]
    ;(one(matrix(), 'cluster-role-c1').props.onChange as (v: string) => void)('Admin')
    await settle()
    expect(t.put).toEqual([])
    expect(refusal(matrix(), 'cluster-role-matrix-refusal')).toContain('already has a role on this cluster')
  })
})

describe("the window's Add for a person the list does not show", () => {
  it.each([['is not read yet', ''], ['is older than the grant', 'Write']])('sends nothing over a limited grant when the list %s', async (_, shown) => {
    t.shown = shown
    t.answered = [{ user_id: 'u2', role: 'Read', namespaces: ['a'] }]
    addInWindow('u2')
    await settle()
    expect(t.put).toEqual([])
    expect(refusal(modal(), 'cluster-access-refusal')).toContain('already has a role on this cluster')
  })

  it('sends nothing over a grant for the whole cluster', async () => {
    t.shown = ''
    t.answered = [{ user_id: 'u2', role: 'Admin' }]
    addInWindow('u2')
    await settle()
    expect(t.put).toEqual([])
  })

  it('sends nothing when the grants cannot be read, and says why', async () => {
    t.shown = ''
    t.offline = true
    addInWindow('u2')
    await settle()
    expect(t.put).toEqual([])
    expect(refusal(modal(), 'cluster-access-refusal')).toContain('Network Error')
  })
})
