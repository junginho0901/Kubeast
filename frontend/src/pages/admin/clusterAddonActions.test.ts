import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import NamespaceScopeInput from '@/components/NamespaceScopeInput'
import { adminApi } from '@/services/api/admin'
import ClusterAccessModal from './ClusterAccessModal'
import ClusterRoleMatrix from './ClusterRoleMatrix'
import ClusterAddonControl from './ClusterAddonControl'
import type { ClusterMeta } from '@/services/api/clusters'

// What joins the screens to the addon rules: the question before a save, the lines said when it is done.

const t = vi.hoisted(() => ({
  grants: [] as Record<string, unknown>[], yes: true, asked: 0, put: [] as unknown[][], said: [] as string[], sent: [] as Promise<unknown>[],
  answer: {} as Record<string, unknown>,
  roles: { c1: 'Read' } as Record<string, string>,
  // the screen's mutations of the last render, as react-query keeps a mutation's options current
  options: [] as { mutationFn: (v: unknown) => Promise<unknown>; onSuccess?: (a: unknown, v: unknown) => void; onError?: (e: unknown) => void }[],
  calls: 0, busy: 0, removed: 0,
  // the read before a save and the save itself wait for these
  read: Promise.resolve() as Promise<unknown>, write: Promise.resolve() as Promise<unknown>,
}))

vi.mock('react', async (real) => ({ ...await real<typeof import('react')>(), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'user-cluster-grants' || queryKey[0] === 'cluster-user-roles' ? t.grants
      : queryKey[0] === 'user-cluster-roles' ? t.roles
        : queryKey[0] === 'clusters-all' ? [{ id: 'c1', display_name: 'One' }] : undefined,
    error: null, isLoading: false,
  }),
  useQueryClient: () => ({ invalidateQueries: () => {} }),
  useMutation: (o: (typeof t.options)[number]) => {
    const at = t.calls++
    t.options[at] = o
    return {
      isPending: t.busy > 0,
      mutate: (v: unknown) => {
        t.busy++
        t.sent.push(t.options[at].mutationFn(v).then((a) => t.options[at].onSuccess?.(a, v), (e) => t.options[at].onError?.(e)).finally(() => { t.busy-- }))
      },
    }
  },
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => String(o?.defaultValue ?? k).replace(/\{\{(\w+)\}\}/g, (_, n) => String(o?.[n])) }),
}))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => { t.asked++; return t.yes } }))
vi.mock('@/services/api/client', async (real) => ({
  ...await real<typeof import('@/services/api/client')>(),
  client: { put: async () => ({ data: t.answer }) },
}))
vi.mock('@/services/api', () => ({
  api: {
    getUserClusterGrants: async () => { await t.read; return t.grants },
    getClusterUserRoles: async () => { await t.read; return t.grants },
    setUserClusterRole: async (...args: unknown[]) => { t.put.push(args); await t.write; return t.answer },
    removeUserClusterRole: async () => { t.removed++ },
    setUserClusterAddons: async (...args: unknown[]) => { t.put.push(args) },
  },
}))

const settle = async () => {
  await new Promise((done) => setTimeout(done))
  await Promise.all(t.sent)
  await new Promise((done) => setTimeout(done))
}
const matrix = () => fakeRender(() => { t.calls = 0; return ClusterRoleMatrix({ userID: 'u', canEdit: true }) })
const accessWindow = () => fakeRender(() => { t.calls = 0; return ClusterAccessModal({ cluster: { id: 'c1', display_name: 'One' } as ClusterMeta, onClose: () => {} }) })
const one = (tree: unknown, testId: string) => elementsOf(tree, (p) => p.testId === testId)[0]
// the window's rows are drawn through the pager's render prop
const row = (testId: string) => {
  const [pages] = elementsOf(accessWindow(), (p) => typeof p.children === 'function' && Array.isArray(p.items))
  return one((pages.props.children as (items: unknown, nav: unknown) => unknown)(pages.props.items, null), testId)
}
const held = () => {
  let release = () => {}
  const wait = new Promise<void>((done) => { release = done })
  return { wait, release }
}
const snackbar = (tree: unknown) => elementsOf(tree, (p) => typeof p.message === 'string' && p.testId !== undefined)[0]?.props.message

beforeEach(() => {
  fakeUnmount()
  Object.assign(t, { grants: [], yes: true, asked: 0, put: [], sent: [], answer: {}, roles: { c1: 'Read' }, options: [], calls: 0, busy: 0, removed: 0, read: Promise.resolve(), write: Promise.resolve() })
})

const grantOf = (grant: Record<string, unknown>) => [{ cluster_id: 'c1', user_id: 'u', name: 'u', email: 'u@x', role: 'Read', ...grant }]
const screens = {
  "the user's Cluster access": {
    select: () => one(matrix(), 'cluster-role-c1'),
    box: () => one(matrix(), 'cluster-role-c1-namespaces'),
    others: () => [elementsOf(matrix(), (_, type) => type === ClusterAddonControl)[0]],
  },
  "the cluster's access window": {
    select: () => row('cluster-access-role-u'),
    box: () => row('cluster-access-namespaces-u'),
    others: () => [row('cluster-access-namespaces-u')],
  },
}
type Screen = (typeof screens)[keyof typeof screens]
// as a person presses: a locked control takes nothing
const choose = (screen: Screen, role: string) => {
  const select = screen.select()
  if (select.props.disabled) return false
  ;(select.props.onChange as (v: string) => void)(role)
  return true
}

describe.each(Object.entries(screens))('a save in %s', (_, screen) => {
  it.each([
    ['a limited grant', { namespaces: ['a'] }],
    ['a temporary grant', { expires_at: '2027-01-01T00:00:00Z' }],
  ])('of %s with an addon is asked for a role change, and a no sends nothing', async (__, grant) => {
    t.grants = grantOf({ ...grant, addons: ['dashboard-write'] })
    t.yes = false
    choose(screen, 'Write')
    await settle()
    expect([t.asked, t.put.length]).toEqual([1, 0])
    t.yes = true
    choose(screen, 'Write')
    await settle()
    expect([t.asked, t.put.length]).toEqual([2, 1])
  })

  it('from the namespaces box is asked too', async () => {
    t.grants = grantOf({ addons: ['dashboard-write'] })
    t.yes = false
    ;(screen.box().props.onCommit as (v: string[]) => void)(['a'])
    await settle()
    expect([t.asked, t.put.length]).toEqual([1, 0])
  })

  it('locks the screen until it is done, so the last choice pressed is the one that stays', async () => {
    t.grants = grantOf({})
    const read = held()
    const write = held()
    t.read = read.wait
    t.write = write.wait
    expect(choose(screen, 'Admin')).toBe(true)
    // the read before the save is out
    expect(choose(screen, 'Read')).toBe(false)
    for (const control of screen.others()) expect(control.props.disabled).toBe(true)
    read.release()
    await new Promise((done) => setTimeout(done))
    // the save is out
    expect(choose(screen, 'Read')).toBe(false)
    write.release()
    await settle()
    expect(choose(screen, 'Read')).toBe(true)
    await settle()
    expect(t.put.map((args) => args[2])).toEqual(['Admin', 'Read'])
  })
})

describe('a grant being saved in the user\'s Cluster access', () => {
  it('cannot be removed from under the save', async () => {
    t.grants = grantOf({})
    const read = held()
    t.read = read.wait
    choose(screens["the user's Cluster access"], 'Write')
    expect(choose(screens["the user's Cluster access"], '')).toBe(false)
    read.release()
    await settle()
    expect(t.removed).toBe(0)
  })

  it('is not made again when it is removed elsewhere and the screen reads that before the save', async () => {
    t.grants = grantOf({ namespaces: ['a'] })
    const read = held()
    t.read = read.wait
    choose(screens["the user's Cluster access"], 'Write')
    t.roles = {}
    t.grants = []
    matrix()
    read.release()
    await settle()
    expect(t.put).toEqual([])
  })
})

describe('what is said when a change is done', () => {
  it('after a role save, what became of the addon', async () => {
    t.answer = { addons: [] }
    t.grants = grantOf({ addons: ['dashboard-write'] })
    choose(screens["the user's Cluster access"], 'Write')
    await settle()
    expect(snackbar(matrix())).toContain('Dashboard write was removed from the grant.')
  })

  it('after removing an unknown name, that name and not Dashboard write', async () => {
    t.grants = [{ cluster_id: 'c1', role: 'Read', addons: ['dashboard-write', 'later-addon'] }]
    const [control] = elementsOf(matrix(), (_, type) => type === ClusterAddonControl)
    const tree = ClusterAddonControl(control.props as unknown as Parameters<typeof ClusterAddonControl>[0])
    const [button] = elementsOf(tree, (p) => p['data-testid'] === 'cluster-addon-c1-unknown')
    ;(button.props.onClick as () => void)()
    await settle()
    expect(t.put).toEqual([['u', 'c1', ['dashboard-write']]])
    expect(snackbar(matrix())).toBe('later-addon removed on One. The user signs in again.')
  })

  it('the role save hands the server\'s answer on', async () => {
    t.answer = { addons: ['dashboard-write'] }
    expect(await adminApi.setUserClusterRole('u', 'c1', 'Read')).toEqual(t.answer)
  })
})

describe('the namespaces box while its question is open', () => {
  it('asks once, and a no puts the saved list back', async () => {
    let answer: (saved: boolean) => void = () => {}
    const onCommit = vi.fn(() => new Promise<boolean>((done) => { answer = done }))
    const value = ['a'] // one list: a new one each render would reset the box
    const draw = () => fakeRender(() => NamespaceScopeInput({ value, onCommit, testId: 'ns' })) as { props: Record<string, unknown> }
    ;(draw().props.onChange as (e: unknown) => void)({ target: { value: 'b' } })
    const box = draw()
    ;(box.props.onBlur as () => void)()
    ;(box.props.onBlur as () => void)()
    expect(onCommit).toHaveBeenCalledTimes(1)
    answer(false)
    await settle()
    expect(draw().props.value).toBe('a')
  })
})

describe('the access review', () => {
  it('has the addons column among the cluster roles', () => {
    const src = readFileSync('src/pages/admin/AccessReview.tsx', 'utf8')
    expect(src.slice(src.indexOf('    cluster_roles: ['), src.indexOf('    api_keys: ['))).toContain("{ key: 'addons',")
  })
})
