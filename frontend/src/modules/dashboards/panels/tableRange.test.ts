import { describe, expect, it, vi } from 'vitest'

import type { Panel } from '../model'
import type { Frame } from '../queries'
import type { Table } from '../transforms/types'
import { tableOf, tableOfTables } from './table'

// A table of many rows works out each number column's field and range once, not once for each of its rows (a range over all
// the column's values for every row is the rows squared: 40 000 rows took 3.2 s). The count of rangeOf calls and the length of
// the lists it is given say so; the time is only a loose bound.

const seen = vi.hoisted(() => ({ calls: 0, longest: 0 }))
vi.mock('./common', async (original) => {
  const m = await original<typeof import('./common')>()
  return {
    ...m,
    rangeOf: (...a: Parameters<typeof m.rangeOf>) => {
      seen.calls++
      seen.longest = Math.max(seen.longest, a[1].length)
      return m.rangeOf(...a)
    },
  }
})

const panel: Panel = { kind: 'table', queries: [], fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 80, color: 'state-crit' }] } } }

describe('the range of a number column', () => {
  it('is worked out once for each column of a table of ten thousand rows', () => {
    const n = 10000
    const table: Table = {
      fields: [
        { name: 'pod', type: 'string', values: Array.from({ length: n }, (_, i) => `p${i}`) },
        { name: 'cpu', type: 'number', values: Array.from({ length: n }, (_, i) => i % 100), refId: 'A' },
        { name: 'mem', type: 'number', values: Array.from({ length: n }, (_, i) => (i * 7) % 100), refId: 'B' },
      ],
    }
    seen.calls = 0
    const t0 = Date.now()
    const view = tableOfTables([table], panel)
    const took = Date.now() - t0
    expect(view.rows).toHaveLength(n)
    expect(seen.calls).toBe(2)
    // loose: the squared work took seconds here
    expect(took).toBeLessThan(5000)
    expect(view.rows[85].tokens['field:cpu']).toBe('state-crit')
    expect(view.rows[10].tokens['field:cpu']).toBe('state-ok')
  })

  it('reads two numbers of each query for a table of series, not the list of them all', () => {
    const frames: Frame[] = Array.from({ length: 500 }, (_, i) => ({ refId: 'A', name: `s${i}`, labels: { pod: `p${i}` }, times: [1, 2], values: [0, i % 100] }))
    seen.calls = 0
    seen.longest = 0
    const view = tableOf(panel, frames)
    expect(view.rows).toHaveLength(500)
    expect(seen.longest).toBeLessThanOrEqual(2)
    expect(view.rows[99].tokens['value:A']).toBe('state-crit')
    expect(view.rows[5].shares['value:A']).toBeCloseTo(5 / 99, 5)
  })
})
