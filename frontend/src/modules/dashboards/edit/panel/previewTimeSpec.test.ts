import { afterEach, describe, expect, it, vi } from 'vitest'

// The panel editor's preview reads the range as the view does: the dashboard's now delay is taken off now and its week
// start and fiscal year are in the roundings. Run with React's hooks faked (testing/fakeHooks.ts), no DOM.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  keepPreviousData: undefined,
  useQueryClient: () => ({ fetchQuery: async () => [] }),
  useQuery: () => ({ data: [], isFetched: true }),
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({}) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))

import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import { parseTime } from '../../timeRange'
import { usePreview, type PreviewContext } from './usePreview'

const base: PreviewContext = { variables: [], time: { from: 'now-1h', to: 'now' }, timezone: 'utc', scopeCluster: 'c1', title: 'D' }
const range = (c: PreviewContext) => {
  const ctx = fakeRender(() => usePreview(c)).ctx
  return { fromMs: ctx!.fromMs, toMs: ctx!.toMs }
}

afterEach(() => fakeUnmount())

describe('the panel editor preview\'s range', () => {
  it('ends the dashboard\'s now delay behind now', () => {
    const plain = range(base)
    expect(Date.now() - plain.toMs).toBeLessThan(5000)
    fakeUnmount()
    const delayed = range({ ...base, timeSpec: { nowDelay: '10m' } })
    expect(Date.now() - delayed.toMs).toBeGreaterThan(590_000)
    expect(Date.now() - delayed.toMs).toBeLessThan(615_000)
  })

  it('rounds a week from the dashboard\'s week start and a fiscal year from its first month', () => {
    const week = range({ ...base, time: { from: 'now/w', to: 'now' }, timeSpec: { weekStart: 'monday' } })
    expect(week.fromMs).toBe(parseTime('now/w', week.toMs, false, 'utc', { weekStart: 'monday' }))
    fakeUnmount()
    const fiscal = range({ ...base, time: { from: 'now/fy', to: 'now' }, timeSpec: { fiscalYearStartMonth: 3 } })
    expect(fiscal.fromMs).toBe(parseTime('now/fy', fiscal.toMs, false, 'utc', { fiscalYearStartMonth: 3 }))
    expect(fiscal.fromMs).not.toBe(parseTime('now/fy', fiscal.toMs, false, 'utc'))
  })
})
