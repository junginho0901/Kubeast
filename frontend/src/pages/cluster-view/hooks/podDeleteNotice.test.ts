// the hook runs as a plain function here: react's state and effects are stood in below
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { usePodDelete } from './usePodDelete'

// The page says a pod was deleted only while the cluster it was deleted on is still the selected one.

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: (init: unknown) => [init, () => {}],
  useEffect: () => {},
  useCallback: (fn: unknown) => fn,
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: async () => {} }) }))
vi.mock('../ClusterViewContext', () => ({
  useClusterView: () => ({
    deleteTargetPod: { name: 'web-1', namespace: 'shop' }, isDeletingPod: false, selectedPod: null,
    setIsDeletingPod: () => {}, setDeleteError: () => {}, setDeletingPods: () => {}, closeDetailModal: () => {}, closeDeleteModal: () => {},
  }),
}))
const answer = vi.hoisted(() => ({ resolve: () => {} }))
vi.mock('@/services/api', () => ({ api: { deletePod: () => new Promise<void>((resolve) => { answer.resolve = resolve }) } }))
const announced = vi.hoisted(() => [] as unknown[])
vi.mock('@/services/createdNoticeStore', () => ({ announceDeleted: (_path: string, object: unknown) => { announced.push(object) } }))
vi.stubGlobal('window', { location: { pathname: '/cluster-view' } })

beforeEach(() => {
  announced.length = 0
  setCurrentClusterRef('a')
})

describe('a pod deleted from Cluster View', () => {
  it('is named on the page', async () => {
    const done = usePodDelete().handleDeletePod()
    answer.resolve()
    await done
    expect(announced).toEqual([{ kind: 'Pod', name: 'web-1', namespace: 'shop' }])
  })

  it('is not named once another cluster is selected', async () => {
    const done = usePodDelete().handleDeletePod()
    setCurrentClusterRef('b')
    answer.resolve()
    await done
    expect(announced).toEqual([])
  })
})
