import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Query } from '../../model'
import QueryCards from './QueryCards'
import MaxPointsField from './MaxPointsField'
import { committedPoints } from '../../queryOptions'

// The panel's max data points box under the query cards (G-2, G'-1, G'-2, N-3): shown where it changes a read, handed the form's
// value and a way to change it, saved when the box is left (not for each digit) and not cut to the preview's width.

type El = { type: unknown; props: Record<string, unknown> }
const A: Query = { refId: 'A', store: 'prometheus', expr: 'up' }
const draw = (queries: Query[], kind: string, extra: Record<string, unknown> = {}) => fakeRender(() => QueryCards({
  queries, cluster: 'c1', logStore: 'loki', source: {} as never, completion: {} as never, modes: {}, stale: false, problem: () => undefined,
  onChange: vi.fn(), onRun: vi.fn(), onLeave: vi.fn(), onRefresh: vi.fn(), onMode: vi.fn(), onMetric: vi.fn(), kind, ...extra,
}))
const box = (queries: Query[], kind: string, extra?: Record<string, unknown>) => elementsOf(draw(queries, kind, extra), (_p, type) => type === MaxPointsField)[0] as El | undefined

afterEach(() => fakeUnmount())

describe('where the box is', () => {
  it('is under the cards for a metrics query, given the form\'s value and the way to change it', () => {
    const onMaxPoints = vi.fn()
    const el = box([A], 'timeseries', { onMaxPoints, maxPoints: '300' })
    expect(el?.props.value).toBe('300')
    ;(el?.props.onCommit as (v: string) => void)('400')
    expect(onMaxPoints).toHaveBeenCalledWith('400')
  })

  it('is not there without a way to change it, for log lines or for a trace search', () => {
    expect(box([A], 'timeseries')).toBeUndefined()
    expect(box([{ refId: 'A', store: 'loki', expr: '{a="b"}' }], 'logs', { onMaxPoints: vi.fn() })).toBeUndefined()
    expect(box([{ refId: 'A', store: 'tempo', expr: '{ resource.service.name = "x" }' }], 'table', { onMaxPoints: vi.fn() })).toBeUndefined()
  })

  it('is there for a TraceQL metrics query and a LogQL metric query on a numeric panel', () => {
    expect(box([{ refId: 'A', store: 'tempo', expr: '{ } | rate()' }], 'timeseries', { onMaxPoints: vi.fn() })).toBeDefined()
    expect(box([{ refId: 'A', store: 'loki', expr: 'rate({a="b"}[1m])' }], 'timeseries', { onMaxPoints: vi.fn() })).toBeDefined()
    expect(box([{ refId: 'A', store: 'loki', expr: '{a="b"}' }], 'table', { onMaxPoints: vi.fn() })).toBeUndefined()
  })
})

describe('what is typed', () => {
  it('is saved as a whole number of at least 1, nothing for an empty box, and is not cut to the preview\'s width', () => {
    expect(committedPoints('3000', '')).toBe('3000')
    expect(committedPoints('300.4', '')).toBe('300')
    expect(committedPoints('  ', '12')).toBe('')
    expect(committedPoints('0', '12')).toBe('12')
    expect(committedPoints('abc', '12')).toBe('12')
  })
})
