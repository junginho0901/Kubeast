import { describe, expect, it, vi } from 'vitest'
import { cursorMetaOf, onCursorMeta, publishCursor, sharedRows } from './seriesDraw'

// A graph reading a shared cursor on a Filtered tooltip must draw again when the sending graph moves to another series
// at the same x: the listener is what wakes it.

describe('the shared cursor meta', () => {
  it('wakes a listener when the sender moves to another series, not when it stays on one', () => {
    const fn = vi.fn()
    const stop = onCursorMeta('k8-a', fn)
    publishCursor('k8-a', { labels: { pod: 'a' }, unit: 'bytes' })
    expect(fn).toHaveBeenCalledTimes(1)
    publishCursor('k8-a', { labels: { pod: 'a' }, unit: 'bytes' })
    expect(fn).toHaveBeenCalledTimes(1)
    publishCursor('k8-a', { labels: { pod: 'b' }, unit: 'bytes' })
    expect(fn).toHaveBeenCalledTimes(2)
    publishCursor('k8-a', null)
    expect(fn).toHaveBeenCalledTimes(3)
    stop()
    publishCursor('k8-a', { labels: { pod: 'c' }, unit: 'bytes' })
    expect(fn).toHaveBeenCalledTimes(3)
    publishCursor('k8-a', null)
  })

  it('lists the rows of the series the sender moved to once the listener has run', () => {
    const series = [{ labels: { pod: 'a' }, unit: 'bytes' }, { labels: { pod: 'b' }, unit: 'bytes' }]
    const rows = [{ i: 0 }, { i: 1 }]
    let listed: number[] = []
    const stop = onCursorMeta('k8-b', () => { listed = sharedRows(rows, series, cursorMetaOf('k8-b')).map((r) => r.i) })
    publishCursor('k8-b', { labels: { pod: 'a' }, unit: 'bytes' })
    expect(listed).toEqual([0])
    publishCursor('k8-b', { labels: { pod: 'b' }, unit: 'bytes' })
    expect(listed).toEqual([1])
    stop()
    publishCursor('k8-b', null)
  })

  it('keeps one group\'s listeners apart from another\'s', () => {
    const fn = vi.fn()
    const stop = onCursorMeta('k8-c', fn)
    publishCursor('k8-other', { labels: {}, unit: undefined })
    expect(fn).not.toHaveBeenCalled()
    stop()
    publishCursor('k8-other', null)
  })
})
