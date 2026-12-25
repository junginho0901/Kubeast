import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const read = vi.hoisted(() => ({ fails: false, typeless: false, keys: [] as unknown[][], asked: [] as { kind: unknown; enabled: unknown }[] }))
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
  useQuery: (o: { queryKey: unknown[]; enabled?: boolean }) => (read.keys.push(o.queryKey), read.asked.push({ kind: o.queryKey[2], enabled: o.enabled }), {
    data: o.queryKey[2] === 'types' ? { types: read.typeless ? [] : [{ id: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', name: 'cpu' }] } : undefined,
    error: null, isError: read.fails && o.queryKey[2] === 'labels', isFetching: false, isLoading: false, isPending: false, refetch: () => undefined,
  }),
}))

import ProfilesView, { LABEL_DEBOUNCE_MS } from './ProfilesView'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  fakeUnmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  read.keys = []
  read.asked = []
  read.typeless = false
})

const draw = () => {
  vi.stubGlobal('window', globalThis)
  return fakeRender(() => ProfilesView())
}
const typed = (text: string) => {
  const field = elementsOf(draw(), (p) => p['data-testid'] === 'profiles-label')[0]!.props as unknown as { onChange: (v: string) => void }
  field.onChange(text)
  // the field is read after it has stood still
  draw()
  vi.advanceTimersByTime(LABEL_DEBOUNCE_MS)
  return elementsOf(draw(), (p) => p['data-testid'] === 'profiles-label-failed')
}

describe('the completions of the label field', () => {
  it('say when their read failed', () => {
    read.fails = true
    expect(typed('po')).toHaveLength(1)
  })

  it('say nothing when it did not', () => {
    read.fails = false
    expect(typed('po')).toHaveLength(0)
  })

  it('are read for the chosen type', () => {
    read.fails = false
    typed('po')
    const lists = read.keys.filter((k) => k[2] === 'labels')
    expect(lists.length).toBeGreaterThan(0)
    expect(lists.every((k) => k.includes('process_cpu:cpu:nanoseconds:cpu:nanoseconds'))).toBe(true)
  })

  it('are not read while there is no type', () => {
    const asked = () => {
      read.asked = []
      typed('po')
      typed('pod=a')
      const split = elementsOf(draw(), (p) => typeof p.onFocusCapture === 'function')[0]!.props as unknown as { onFocusCapture: () => void }
      split.onFocusCapture()
      draw()
      return read.asked.filter((q) => (q.kind === 'labels' || q.kind === 'labelValues') && q.enabled)
    }
    expect(asked().length).toBeGreaterThan(0)
    fakeUnmount()
    read.typeless = true
    expect(asked()).toHaveLength(0)
  })
})
