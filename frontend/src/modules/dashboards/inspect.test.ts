import { describe, expect, it } from 'vitest'

import type { PanelRequest } from './queries'
import type { PanelResult } from './panels/common'
import { inspectOf, PREVIEW_CHARS } from './inspect'
import { runTransforms } from './transforms'
import { framesToTables } from './transforms/types'

const requests: PanelRequest[] = [
  { kind: 'prometheus', refId: 'A', cluster: 'c', expr: 'up', instant: false, start: 100, end: 200, step: 15, interval: '15s' },
  { kind: 'skipped', refId: 'B', reason: 'empty' },
]
const result: PanelResult = {
  frames: [{ refId: 'A', name: 'up', labels: {}, times: [1, 2, 3], values: [1, null, 1] }],
  moreSeries: 2, logs: [], logsTruncated: false,
}

describe('query inspector data', () => {
  it('lists the requests as sent and the one not sent with its reason', () => {
    const i = inspectOf(requests, result, 5, null)
    expect(i.requests[0]).toMatchObject({ refId: 'A', kind: 'prometheus', expr: 'up', start: 100, end: 200, step: 15 })
    expect(i.requests[1]).toMatchObject({ refId: 'B', skipped: 'empty' })
  })

  it('counts series, points, empty points and the size from the answer alone', () => {
    const i = inspectOf(requests, result, 5, null)
    expect(i.series).toEqual([{ refId: 'A', name: 'up', points: 3, nulls: 1 }])
    expect(i.stats).toMatchObject({ queries: 2, sent: 1, series: 1, points: 3, moreSeries: 2, readAt: 5 })
    expect(i.stats.bytes).toBeGreaterThan(20)
  })

  it('shows each transformation step and the rows after them', () => {
    const run = runTransforms(framesToTables(result.frames), [{ id: 'limit', options: { limitField: 2 } }])
    const i = inspectOf(requests, result, 5, run)
    expect(i.stats.steps).toEqual([{ id: 'limit', rowsIn: 3, rowsOut: 2 }])
    expect(i.stats.transformedRows).toBe(2)
  })

  it('cuts the preview of a long answer and says it', () => {
    const long: PanelResult = { ...result, frames: [{ refId: 'A', name: 'x'.repeat(PREVIEW_CHARS), labels: {}, times: [1], values: [1] }] }
    const i = inspectOf(requests, long, undefined, null)
    expect(i.json).toHaveLength(PREVIEW_CHARS)
    expect(i.jsonCut).toBe(true)
  })
})
