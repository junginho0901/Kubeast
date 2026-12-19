import { describe, expect, it } from 'vitest'
import { timelineRowKey } from './timelineRowKey'

const rollout = (name: string, revision: number) => ({ type: 'rollout' as const, data: { namespace: 'ns', kind: 'Deployment', name, revision } })

describe('timeline row keys', () => {
  it('keep a rollout row on its own workload when the list shifts', () => {
    const before = [rollout('a', 3), rollout('b', 7)]
    const after = [{ type: 'event' as const }, ...before]
    // the row that was first (index 0) is now index 1: its key must not change, nor move to another row
    expect(timelineRowKey(after[1], 1)).toBe(timelineRowKey(before[0], 0))
    expect(timelineRowKey(after[2], 2)).toBe(timelineRowKey(before[1], 1))
  })
  it('differ between two rollouts at the same position on different pages', () => {
    expect(timelineRowKey(rollout('a', 3), 0)).not.toBe(timelineRowKey(rollout('b', 7), 0))
  })
  it('stay unique across kinds of row', () => {
    expect(new Set([timelineRowKey({ type: 'event' }, 0), timelineRowKey(rollout('a', 1), 0)]).size).toBe(2)
  })
})
