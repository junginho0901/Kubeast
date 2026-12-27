import { describe, expect, it } from 'vitest'

import { timelineUnread } from './annotations'

const summary = (over: Record<string, unknown>) => ({ summary: { total_events: 0, ...over } }) as never
const all = { rollouts: true, events: 'all' as const }

describe('what a timeline answer says it did not read', () => {
  it('names the parts the marks would have shown', () => {
    expect(timelineUnread(summary({ not_read_in: { events: 'team-b: forbidden', rollouts: 'team-c: forbidden' } }), all)).toEqual(['events team-b: forbidden', 'rollouts team-c: forbidden'])
  })

  it('leaves out a part nothing draws', () => {
    expect(timelineUnread(summary({ not_read_in: { events: 'x', rollouts: 'y' } }), { rollouts: false, events: 'warning' })).toEqual(['events x'])
    expect(timelineUnread(summary({ not_read_in: { events: 'x' }, rollouts_error: 'boom' }), { rollouts: true, events: 'none' })).toEqual(['rollouts boom'])
  })

  it('says nothing when everything was read, or nothing is read yet', () => {
    expect(timelineUnread(summary({}), all)).toEqual([])
    expect(timelineUnread(undefined, all)).toEqual([])
  })
})
