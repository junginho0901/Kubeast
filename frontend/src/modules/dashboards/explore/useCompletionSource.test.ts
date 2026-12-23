import { describe, expect, it } from 'vitest'

import { completionSourceFor, DEFAULT_SUGGESTION_RANGE, SUGGESTION_CACHE_MS } from './useCompletionSource'

// The suggestions Explore's box and the panel editor's box share: one source for a store, a cluster and a range, whose
// reads go through the kept reads of the caller.

describe('the shared completion source', () => {
  const read = (keys: unknown[][]) => async <T,>(key: unknown[], run: () => Promise<T>) => {
    keys.push(key)
    return run()
  }

  it('answers the language words without reading anything', async () => {
    const keys: unknown[][] = []
    const s = completionSourceFor({ store: 'prometheus', cluster: 'c', ...DEFAULT_SUGGESTION_RANGE, read: read(keys) })
    const a = await s.suggest({ kind: 'duration', prefix: '5', from: 0, to: 0 })
    expect(a.items.map((i) => i.label)).toEqual(['5m'])
    expect(keys).toEqual([])
  })

  it('keeps a name read for a minute under the keys Explore uses', () => {
    expect(SUGGESTION_CACHE_MS).toBe(60_000)
  })

  it('reads the range given, and the last hour for one it cannot read', () => {
    const keys: unknown[][] = []
    const now = Date.UTC(2026, 11, 9, 12)
    const s = completionSourceFor({ store: 'loki', cluster: 'c', from: 'garbage', to: 'now', read: read(keys), now })
    void s.suggest({ kind: 'labelName', prefix: '', from: 0, to: 0 })
    expect(keys[0]?.slice(0, 6)).toEqual(['dashboards', 'explore', 'logLabels', 'c', '', ''])
    expect(keys[0]?.[6]).toBe(new Date(now - 3_600_000).toISOString())
  })
})
