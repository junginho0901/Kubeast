import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('../strings', () => ({}))
vi.mock('react-router-dom', () => ({ useSearchParams: () => [new URLSearchParams(), () => undefined] }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useObsSources', () => ({
  useObsSources: () => ({ profiles: { choices: [{ name: 'a', default: true }, { name: 'b' }] } }),
}))
const TYPES = [{ id: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', name: 'cpu' }, { id: 'memory:inuse_space:bytes:space:bytes', name: 'memory' }]
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[] }) => ({
    data: o.queryKey[2] === 'types' ? { types: TYPES } : undefined,
    error: null, isError: false, isFetching: false, isLoading: false, isPending: false, refetch: () => undefined,
  }),
}))

import { pickOption } from '@/components/dropdownPick'
import ProfilesView from './ProfilesView'

afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

type Dropdown = { value: string; onChange: (v: string) => void }
const dropdown = (tree: unknown, label: string) =>
  elementsOf(tree, (p) => p.ariaLabel === label)[0]!.props as unknown as Dropdown
const draw = () => {
  vi.stubGlobal('window', globalThis)
  return fakeRender(() => ProfilesView())
}

// A native select reports no change when its own value is picked again, so choosing the current store left the chosen
// profile type alone; the store's change resets the type to its default, which the dropdown must not do for the same value.
describe('the Profiles store picked again', () => {
  it('keeps the chosen type when it is the store already shown', () => {
    const tree = draw()
    dropdown(tree, 'dashboards.profiles.type').onChange(TYPES[1].id)
    const chosen = dropdown(draw(), 'dashboards.profiles.type')
    expect(chosen.value).toBe(TYPES[1].id)
    const store = dropdown(draw(), 'dashboards.profiles.store')
    expect(store.value).toBe('a')
    pickOption(store.value, store.value, store.onChange)
    expect(dropdown(draw(), 'dashboards.profiles.type').value).toBe(TYPES[1].id)
  })

  it('resets the type to its default for another store', () => {
    const tree = draw()
    dropdown(tree, 'dashboards.profiles.type').onChange(TYPES[1].id)
    const store = dropdown(draw(), 'dashboards.profiles.store')
    pickOption(store.value, 'b', store.onChange)
    expect(dropdown(draw(), 'dashboards.profiles.store').value).toBe('b')
    expect(dropdown(draw(), 'dashboards.profiles.type').value).toBe(TYPES[0].id)
  })
})

describe('the Profiles screen', () => {
  it('has the title and the line under it that the other signal screens have', () => {
    const head = elementsOf(draw(), (p) => p.description === 'dashboards.signal.profilesSubtitle')
    expect(head).toHaveLength(1)
    expect(elementsOf(head[0]!.props.title, (p) => p.children === 'dashboards.signal.profilesTitle')).toHaveLength(1)
  })
})
