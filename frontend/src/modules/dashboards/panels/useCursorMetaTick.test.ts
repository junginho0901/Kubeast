import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'

import { mount, type Mounted } from '@/testing/renderTest'

import { publishCursor } from './seriesDraw'
import { useCursorMetaTick } from './useCursorMetaTick'

// A graph on a Filtered tooltip that reads a shared cursor draws again when the sender moves to another series.

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  publishCursor('tick-a', null)
})

function Probe({ syncKey, filtered, skip }: { syncKey: string | undefined; filtered: boolean; skip?: () => boolean }) {
  const tick = useCursorMetaTick(syncKey, filtered, skip)
  return createElement('span', { 'data-testid': 'tick' }, String(tick))
}

const tickOf = (m: Mounted): string => m.findAll((n) => n.attributes['data-testid'] === 'tick')[0].textContent

describe('useCursorMetaTick', () => {
  it('moves on when the sender moves to another series, and only then', async () => {
    mounted = await mount(createElement(Probe, { syncKey: 'tick-a', filtered: true }))
    await mounted.settle()
    expect(tickOf(mounted)).toBe('0')
    publishCursor('tick-a', { labels: { pod: 'a' }, unit: 'bytes' })
    await mounted.settle()
    expect(tickOf(mounted)).toBe('1')
    publishCursor('tick-a', { labels: { pod: 'a' }, unit: 'bytes' })
    await mounted.settle()
    expect(tickOf(mounted)).toBe('1')
    publishCursor('tick-a', { labels: { pod: 'b' }, unit: 'bytes' })
    await mounted.settle()
    expect(tickOf(mounted)).toBe('2')
  })

  it('stays still on a tooltip that is not Filtered, with no sync key, or while the graph is the sender', async () => {
    for (const props of [{ syncKey: 'tick-a', filtered: false }, { syncKey: undefined, filtered: true }, { syncKey: 'tick-a', filtered: true, skip: () => true }]) {
      mounted = await mount(createElement(Probe, props))
      await mounted.settle()
      publishCursor('tick-a', { labels: { pod: 'x' }, unit: undefined })
      await mounted.settle()
      expect(tickOf(mounted)).toBe('0')
      publishCursor('tick-a', null)
      await mounted.unmount()
      mounted = null
    }
  })

  it('stops listening once the graph is gone', async () => {
    mounted = await mount(createElement(Probe, { syncKey: 'tick-a', filtered: true }))
    await mounted.settle()
    await mounted.unmount()
    mounted = null
    // nothing left to wake: publishing must not throw
    expect(() => publishCursor('tick-a', { labels: { pod: 'z' }, unit: undefined })).not.toThrow()
  })
})
