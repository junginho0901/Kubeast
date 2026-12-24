import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// The Routing tab's reads again: the one after a time interval passes does not cut short a read already under way, and a
// test read again keeps its answer on screen meanwhile.

const reads = vi.hoisted(() => ({ fetching: false, reread: [] as (() => void)[], routes: vi.fn(), test: vi.fn() }))
const explain = { labels: {}, matches: [], read_at: '2026-12-22T01:00:00Z' }

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('./useStoreNow', () => ({ useStoreNow: () => 0, useRereadOnce: (...args: unknown[]) => { reads.reread.push(args[4] as () => void) } }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => queryKey[3] === 'test'
    ? { data: queryKey[4] ? explain : undefined, isFetching: reads.fetching, error: null, dataUpdatedAt: 1, refetch: reads.test }
    : { data: { route: { receiver: 'team' }, receivers: [], inhibit: [], time_intervals: [], nodes: 1, inhibit_rules: 0, read_at: explain.read_at, config_hash: 'abc' }, isLoading: false, error: null, refetch: reads.routes },
}))

import RoutingTab, { ExplainView } from './RoutingTab'

const draw = () => fakeRender(() => RoutingTab())
const one = (testId: string) => elementsOf(draw(), (p) => p['data-testid'] === testId)[0]
afterEach(() => { fakeUnmount(); reads.fetching = false; reads.reread = [] })

describe('the Routing tab read again', () => {
  it('leaves a read under way alone when a time interval passes', () => {
    draw()
    for (const reread of reads.reread.slice(-2)) reread()
    expect(reads.routes).toHaveBeenCalledWith({ cancelRefetch: false })
    expect(reads.test).toHaveBeenCalledWith({ cancelRefetch: false })
  })

  it('keeps the answer of a test on screen while the same test is read again', () => {
    ;(one('routing-test-alertname').props.onChange as (e: unknown) => void)({ target: { value: 'Foo' } })
    const form = elementsOf(draw(), (_p, type) => type === 'form')[0]
    ;(form.props.onSubmit as (e: unknown) => void)({ preventDefault: () => {} })
    reads.fetching = true
    expect(elementsOf(draw(), (_p, type) => type === ExplainView)).toHaveLength(1)
  })
})
