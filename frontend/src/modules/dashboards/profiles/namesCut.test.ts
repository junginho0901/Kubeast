import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const answer = vi.hoisted(() => ({ truncated: false }))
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
  useObsSources: () => ({ profiles: { choices: [{ name: 'a', default: true }] } }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[] }) => ({
    data: o.queryKey[2] === 'types' ? { types: [{ id: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', name: 'cpu' }] }
      : o.queryKey[2] === 'labels' ? { labels: ['pod'], truncated: answer.truncated } : undefined,
    error: null, isError: false, isFetching: false, isLoading: false, isPending: false, refetch: () => undefined,
  }),
}))

import ProfilesView from './ProfilesView'

afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

const cutNotes = () => {
  vi.stubGlobal('window', globalThis)
  return elementsOf(fakeRender(() => ProfilesView()), (p) => p['data-testid'] === 'profiles-split-names-cut')
}

describe('the label names of the split box', () => {
  it('say when the store holds more than are listed', () => {
    answer.truncated = true
    expect(cutNotes()).toHaveLength(1)
  })

  it('say nothing when the list is whole', () => {
    answer.truncated = false
    expect(cutNotes()).toHaveLength(0)
  })
})
