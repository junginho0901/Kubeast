import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Query } from '../../model'
import QueryCards from './QueryCards'

// The editor's "Make it cheaper with AI" button sends the numbers the card shows for the read: the step, the range, the
// series, the points and the samples the store said it read.

type El = { type: unknown; props: Record<string, unknown> }
const A: Query = { refId: 'A', store: 'prometheus', expr: 'up' }
const draw = (extra: Record<string, unknown>) => fakeRender(() => QueryCards({
  queries: [A], cluster: 'c1', logStore: 'loki', source: {} as never, completion: {} as never, modes: {}, stale: false, problem: () => undefined,
  onChange: vi.fn(), onRun: vi.fn(), onLeave: vi.fn(), onRefresh: vi.fn(), onMode: vi.fn(), onMetric: vi.fn(), kind: 'timeseries', ...extra,
}))
const noteOf = (extra: Record<string, unknown>): Record<string, unknown> => {
  const ask = elementsOf(draw(extra), (p) => (p as { testId?: string }).testId === 'panel-query-ai-0')[0] as El | undefined
  expect(ask).toBeDefined()
  return ((ask as El).props.request as () => { note: Record<string, unknown> })().note
}

afterEach(() => fakeUnmount())

describe('the note of the editor\'s cost button', () => {
  it('carries the step, the range, the series, the points and the samples of the card\'s read', () => {
    const note = noteOf({ rangeSec: 3600, status: { A: { refId: 'A', reading: false, series: 3, tookMs: 120, stepSec: 60, samples: 5000 } } })
    expect(note.step_seconds).toBe(60)
    expect(note.range_seconds).toBe(3600)
    expect(note.series).toBe(3)
    expect(note.took_ms).toBe(120)
    expect(note.samples_read).toBe(5000)
    expect(typeof note.points).toBe('number')
  })

  it('holds no measured number before the query has been read', () => {
    const note = noteOf({ rangeSec: 3600 })
    expect(note.query).toBe('up')
    expect(note.series).toBeUndefined()
    expect(note.step_seconds).toBeUndefined()
    expect(note.took_ms).toBeUndefined()
  })
})
