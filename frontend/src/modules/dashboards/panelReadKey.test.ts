import { describe, expect, it } from 'vitest'

import type { Frame } from './queries'
import { panelReadOf, type ReadSnapshot } from './usePanelResult'

const frame = (refId: string, value: number): Frame => ({ refId, name: 'up', labels: {}, times: [1], values: [value] })
const snap = (refId: string, at: number, value: number, answeredAs = refId): ReadSnapshot => ({
  skipped: false, pending: false, failed: false, refId, dataUpdatedAt: at, errorUpdatedAt: 0,
  data: { frames: [frame(answeredAs, value)], moreSeries: 0, logs: [], logsTruncated: false },
})

describe('what a panel read says about its reads', () => {
  it('its read key changes when one query is read again though the oldest read stays', () => {
    const first = panelReadOf(null, [snap('A', 100, 1), snap('B', 100, 10)]).read
    const second = panelReadOf(null, [snap('A', 100, 1), snap('B', 200, 99)]).read
    expect(second.readAt).toBe(first.readAt)
    expect(second.readKey).not.toBe(first.readKey)
  })

  it('keeps how long each request took, by the refId this panel sent it with', () => {
    const a = snap('A', 100, 1)
    const b = snap('B', 100, 2)
    a.data = { ...a.data!, tookMs: 120 }
    b.data = { ...b.data!, tookMs: 30 }
    expect(panelReadOf(null, [a, b]).read.result?.took).toEqual({ A: 120, B: 30 })
  })

  it('joins the warnings of its reads, each once, and has none when no read said one', () => {
    const a = snap('A', 100, 1)
    const b = snap('B', 100, 2)
    expect(panelReadOf(null, [a, b]).read.result?.warnings).toBeUndefined()
    a.data = { ...a.data!, warnings: ['x', 'y'] }
    b.data = { ...b.data!, warnings: ['y', 'z'] }
    expect(panelReadOf(null, [a, b]).read.result?.warnings).toEqual(['x', 'y', 'z'])
  })

  it('the frames of a read another panel sent are named by this panel\'s request', () => {
    // the cache holds the answer under the refId of the panel that read it first
    const mine = panelReadOf(null, [snap('A', 100, 1, 'A~cmp'), snap('A~cmp', 100, 2, 'A')]).read
    expect(mine.result?.frames.map((f) => f.refId)).toEqual(['A', 'A~cmp'])
  })
})
