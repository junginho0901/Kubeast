import { describe, expect, it } from 'vitest'

import { traceQuality } from './quality'
import type { TraceSpan } from './traceModel'

const sp = (spanId: string, parentSpanId: string | undefined, startMs: number, durationMs: number, service = 's'): TraceSpan =>
  ({ spanId, parentSpanId, service, name: spanId, start: new Date(1_700_000_000_000 + startMs).toISOString(), durationMs })
const base = { traceId: 't', truncated: false, hidden: 0 }

describe('traceQuality', () => {
  it('finds nothing in a clean trace', () => {
    const q = traceQuality({ ...base, spans: [sp('1', undefined, 0, 100), sp('2', '1', 10, 50)] })
    expect(q.issues).toEqual([])
    expect(q.spans).toBe(2)
  })

  it('names orphans, extra tops, skew, missing service and duplicate IDs', () => {
    const q = traceQuality({
      ...base,
      spans: [sp('1', undefined, 100, 100), sp('x', undefined, 0, 5, ''), sp('2', '1', 50, 10), sp('3', '1', 150, 100), sp('4', 'gone', 0, 1), sp('2', '1', 120, 1)],
    })
    expect(q.counts).toMatchObject({ noService: 1, orphans: 1, tops: 2, beforeParent: 1, afterParent: 1, duplicateIds: 1 })
    expect(q.issues).toEqual(['noService', 'orphans', 'tops', 'beforeParent', 'afterParent', 'duplicateIds'])
  })

  it('counts a cut trace and a span with no time, and leaves a trace with no top span to its orphans', () => {
    const bad: TraceSpan = { spanId: 'z', parentSpanId: 'y', name: 'z', service: 's', start: '', durationMs: 0 }
    const q = traceQuality({ traceId: 't', truncated: true, hidden: 3, spans: [bad] })
    expect(q.counts.noTime).toBe(1)
    expect(q.counts.cut).toBe(2)
    expect(q.counts.tops).toBe(0)
  })
})
