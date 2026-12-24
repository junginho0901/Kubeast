import { describe, expect, it } from 'vitest'

import type { Panel, Query } from './model'
import { duplicateQueries } from './sharedQuery'

// G6: the same text in two named stores is two queries, not one written twice.
const q = (source?: string): Query => ({ refId: 'A', expr: 'up', ...(source === undefined ? {} : { source }) }) as Query
const panels = (a?: string, b?: string): Record<string, Panel> => ({
  one: { kind: 'timeseries', queries: [q(a)] },
  two: { kind: 'stat', queries: [q(b)] },
})

describe('duplicate queries and the store name', () => {
  it('finds one written twice in the default store (no name, or an empty one)', () => {
    expect(duplicateQueries(panels())).toHaveLength(1)
    expect(duplicateQueries(panels(undefined, ''))).toHaveLength(1)
  })

  it('finds one written twice in one named store, and not the same text in two named stores', () => {
    expect(duplicateQueries(panels('thanos', 'thanos'))).toHaveLength(1)
    expect(duplicateQueries(panels('thanos', 'mimir'))).toEqual([])
    expect(duplicateQueries(panels('thanos', undefined))).toEqual([])
  })
})
