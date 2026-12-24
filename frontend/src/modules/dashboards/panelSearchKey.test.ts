import { describe, expect, it } from 'vitest'

import type { FoundTrace, TraceSearchRead } from './api'
import { panelReadOf, type ReadSnapshot } from './usePanelResult'

const found: FoundTrace = { traceId: 't', matched: 1, spans: [] }
const search: TraceSearchRead = { cluster: 'c', expr: '{ }', start: 'a', end: 'b', limit: 20, spss: 3 }
const snap = (refId: string, at: number, withSearch = true): ReadSnapshot => ({
  skipped: false, pending: false, failed: false, refId, dataUpdatedAt: at, errorUpdatedAt: 0,
  data: { frames: [], moreSeries: 0, traces: [found], ...(withSearch ? { search: { ...search, expr: `{ ${refId} }` } } : {}) },
})

describe('what the panel read gives a table of traces', () => {
  it('puts the read key on the answer, the same one the read carries, and a new one for a new read', () => {
    const first = panelReadOf(null, [snap('A', 100)]).read
    expect(first.result?.readKey).toBe(first.readKey)
    expect(first.readKey).toBe('100')
    expect(panelReadOf(null, [snap('A', 200)]).read.result?.readKey).toBe('200')
  })

  it('keeps the search for Load more only when one search made the table', () => {
    expect(panelReadOf(null, [snap('A', 1)]).read.result?.search?.expr).toBe('{ A }')
    expect(panelReadOf(null, [snap('A', 1), snap('B', 1)]).read.result?.search).toBeUndefined()
    // a second query that is no search leaves the one search the whole answer
    expect(panelReadOf(null, [snap('A', 1), { ...snap('B', 1, false), data: { frames: [], moreSeries: 0 } }]).read.result?.search?.expr).toBe('{ A }')
  })
})
