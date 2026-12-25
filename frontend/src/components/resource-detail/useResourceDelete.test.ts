/* eslint-disable react-hooks/rules-of-hooks -- the hook runs as a plain function here: react's state, refs and effects and the mutation are stood in below */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import drawerSource from '../ResourceDetailDrawer.tsx?raw'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { useResourceDelete } from './useResourceDelete'

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))

// A delete pressed in the drawer answers a moment later. When back, forward or a link moved the drawer to another object
// meanwhile, the answer is about the object the delete was pressed for: that one is named as deleted and read again, and
// the drawer of the other object stays open with nothing of that delete in it.

// The hook's state between calls, as React keeps it between renders; effects run after each call, as after a commit.
const drawn = vi.hoisted(() => ({ frame: null as null | { cluster: string } }))
const slots: unknown[] = []
let cursor = 0
let effects: (() => void)[] = []
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  // null in the drawer, a Dock window's frame in one
  useContext: () => drawn.frame,
  useState: (init: unknown) => {
    const at = cursor++
    if (!(at in slots)) slots[at] = init
    return [slots[at], (next: unknown) => { slots[at] = typeof next === 'function' ? (next as (p: unknown) => unknown)(slots[at]) : next }]
  },
  useRef: (init: unknown) => {
    const at = cursor++
    if (!(at in slots)) slots[at] = { current: init }
    return slots[at]
  },
  useEffect: (fn: () => void) => { effects.push(fn) },
}))
vi.mock('react-dom', () => ({ flushSync: (fn: () => void) => fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }))

// TanStack's mutation: the function of the render it was pressed in runs; its callbacks are those of the newest render
// (the observer hands the mutation each render's options), with the variables it was pressed with.
type Options = { mutationFn: (v: unknown) => Promise<unknown>; onSuccess?: (d: unknown, v: unknown) => unknown; onError?: (e: unknown, v: unknown) => unknown }
const mutation = vi.hoisted(() => ({ latest: null as Options | null, pending: false, variables: undefined as unknown }))
const invalidated: unknown[] = []
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: async ({ queryKey }: { queryKey: unknown }) => { invalidated.push(queryKey) } }),
  useMutation: (options: Options) => {
    mutation.latest = options
    return {
      isPending: mutation.pending,
      variables: mutation.variables,
      mutate: (variables: unknown) => {
        mutation.pending = true
        mutation.variables = variables
        options.mutationFn(variables).then(
          async (data) => { mutation.pending = false; await mutation.latest?.onSuccess?.(data, variables) },
          (err) => { mutation.pending = false; mutation.latest?.onError?.(err, variables) },
        )
      },
    }
  },
}))

const answer = vi.hoisted(() => ({ resolve: () => {}, reject: (_e: unknown) => {} }))
const api = vi.hoisted(() => ({
  deleteConfigMap: vi.fn(() => new Promise<void>((resolve, reject) => { answer.resolve = resolve; answer.reject = reject })),
  deletePod: vi.fn(() => new Promise<void>((resolve, reject) => { answer.resolve = resolve; answer.reject = reject })),
  evictPod: vi.fn(() => new Promise<void>((resolve, reject) => { answer.resolve = resolve; answer.reject = reject })),
}))
vi.mock('@/services/api', () => ({ api }))
const announced = vi.hoisted(() => [] as unknown[])
vi.mock('@/services/createdNoticeStore', () => ({ announceDeleted: (_path: string, object: unknown) => { announced.push(object) } }))
vi.stubGlobal('window', { location: { pathname: '/configuration/configmaps' } })

const close = vi.fn()
const configMap = (name: string) => ({ kind: 'ConfigMap', namespace: 'shop', name })
const render = (target: ReturnType<typeof configMap> | null) => {
  cursor = 0
  effects = []
  const out = useResourceDelete({ target, close })
  effects.forEach((fn) => fn())
  return out
}
const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  setCurrentClusterRef('c1')
  slots.length = 0
  invalidated.length = 0
  announced.length = 0
  close.mockClear()
  drawn.frame = null
  api.deleteConfigMap.mockClear()
  api.deletePod.mockClear()
  api.evictPod.mockClear()
  mutation.pending = false
  mutation.variables = undefined
})

describe('a delete that answers after the drawer moved to another object', () => {
  it('deletes and names the object it was pressed for, and leaves the other object\'s drawer open', async () => {
    render(configMap('a')).deleteObject()
    render(configMap('b'))
    answer.resolve()
    await settle()
    expect(api.deleteConfigMap).toHaveBeenCalledWith('shop', 'a', 'c1')
    expect(announced).toEqual([{ kind: 'ConfigMap', name: 'a', namespace: 'shop' }])
    expect(close).not.toHaveBeenCalled()
    expect(invalidated).toContainEqual(['configmap-describe', 'shop', 'a'])
    expect(invalidated).not.toContainEqual(['configmap-describe', 'shop', 'b'])
  })

  it('says nothing of it on the page of another cluster selected since', async () => {
    render(configMap('a')).deleteObject()
    setCurrentClusterRef('c2')
    answer.resolve()
    await settle()
    expect(api.deleteConfigMap).toHaveBeenCalledWith('shop', 'a', 'c1')
    expect(announced).toEqual([])
  })

  it('shows the other object\'s Delete window no delete under way, nor the refusal of the first', async () => {
    render(configMap('a')).deleteObject()
    expect(render(configMap('b')).deletePending).toBe(false)
    expect(render(configMap('a')).deletePending).toBe(true)
    render(configMap('b'))
    answer.reject({ response: { data: { detail: 'configmaps "a" is forbidden' } } })
    await settle()
    expect(render(configMap('b')).deleteError).toBeNull()
  })
})

describe('a delete that answers while the drawer still shows its object', () => {
  it('closes the drawer and names the object, as before', async () => {
    render(configMap('a')).deleteObject()
    render(configMap('a'))
    answer.resolve()
    await settle()
    expect(close).toHaveBeenCalledTimes(1)
    expect(announced).toEqual([{ kind: 'ConfigMap', name: 'a', namespace: 'shop' }])
  })

  it('keeps a drawer that shows the same name on another cluster since', async () => {
    render(configMap('a')).deleteObject()
    setCurrentClusterRef('c2')
    render(configMap('a'))
    answer.resolve()
    await settle()
    expect(close).not.toHaveBeenCalled()
  })

  it('closes its Dock window whichever cluster is selected by then', async () => {
    drawn.frame = { cluster: 'c1' }
    render(configMap('a')).deleteObject()
    setCurrentClusterRef('c2')
    answer.resolve()
    await settle()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('says why it was refused in that object\'s Delete window', async () => {
    render(configMap('a')).deleteObject()
    answer.reject({ response: { data: { detail: 'configmaps "a" is forbidden' } } })
    await settle()
    expect(render(configMap('a')).deleteError).toBe('configmaps "a" is forbidden')
  })

  it('is what the drawer\'s Delete window presses and waits on', () => {
    expect(drawerSource).toContain('onClick={() => deleteObject(podMode, podCreated)}')
    expect(drawerSource).toContain('busy={deletePending}')
    expect(drawerSource).not.toContain('deleteMutation')
  })
})

// A pod is removed the way the window chose. A PodDisruptionBudget's refusal of an Evict stays in the window with the
// server's reason and goes on to nothing: no delete, no force; a refusal of the caller shuts Evict alone.
describe('a pod removed from the drawer', () => {
  const pod = { kind: 'Pod', namespace: 'shop', name: 'web-1' }
  const opened = () => { const h = render(pod as never); h.setDeleteDialogOpen(true); return render(pod as never) }
  const budget = { response: { status: 409, data: { detail: 'The disruption budget web-pdb needs 2 healthy pods and has 2 currently', code: 'pdb_blocked', pdb: 'web-pdb' } } }

  it('Evict asks for an eviction, Delete for a delete, Force delete for a delete with no grace', () => {
    opened().deleteObject('evict', 1797674400)
    expect(api.evictPod).toHaveBeenCalledWith('shop', 'web-1', 1797674400, 'c1')
    expect(api.deletePod).not.toHaveBeenCalled()
    opened().deleteObject('force', 1797674400)
    expect(api.deletePod).toHaveBeenLastCalledWith('shop', 'web-1', true, 1797674400, 'c1')
    opened().deleteObject('delete', 1797674400)
    expect(api.deletePod).toHaveBeenLastCalledWith('shop', 'web-1', false, 1797674400, 'c1')
  })

  it('a pod replaced by another of the same name says so and nothing else is asked', async () => {
    opened().deleteObject('delete', 1797674400)
    answer.reject({ response: { status: 409, data: { detail: 'This pod was replaced after you chose it' } } })
    await settle()
    expect(render(pod as never).deleteError).toContain('not the pod you were looking at')
    expect(api.deletePod).toHaveBeenCalledTimes(1)
  })

  it('a budget that refuses is shown with its reason, and nothing is deleted after it', async () => {
    opened().deleteObject('evict')
    answer.reject(budget)
    await settle()
    const shown = render(pod as never)
    expect(shown.pdb).toEqual({ message: 'The disruption budget web-pdb needs 2 healthy pods and has 2 currently', pdb: 'web-pdb' })
    expect(shown.deleteError).toBeNull()
    expect(api.deletePod).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(announced).toEqual([])
  })

  it('a refusal of the caller shuts Evict with the cluster\'s words and leaves Delete', async () => {
    opened().deleteObject('evict')
    answer.reject({ response: { status: 403, data: { detail: 'pods "web-1" is forbidden: cannot create resource "pods/eviction"' } } })
    await settle()
    const shown = render(pod as never)
    expect(shown.evictRefusal).toBe('pods "web-1" is forbidden: cannot create resource "pods/eviction"')
    expect(shown.pdb).toBeNull()
    expect(shown.deleteError).toBeNull()
    expect(api.deletePod).not.toHaveBeenCalled()
  })

  it('any other failure of an Evict is an error of the window, and a 409 of a Delete is not a budget', async () => {
    opened().deleteObject('evict')
    answer.reject({ response: { status: 500, data: { detail: 'This pod has more than one PodDisruptionBudget' } } })
    await settle()
    expect(render(pod as never).deleteError).toBe('This pod has more than one PodDisruptionBudget')
    opened().deleteObject('delete')
    answer.reject(budget)
    await settle()
    expect(render(pod as never).pdb).toBeNull()
  })

  it('an evicted pod reads the Pods lists again, both of them', async () => {
    opened().deleteObject('evict')
    answer.resolve()
    await settle()
    expect(invalidated).toContainEqual(['workloads', 'pods'])
    expect(invalidated).toContainEqual(['workloads', 'pods-page'])
  })
})
