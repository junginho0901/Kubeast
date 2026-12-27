import { describe, expect, it } from 'vitest'

import { endedSeries } from './ended'
import type { Frame } from '../queries'

const frame = (name: string, values: (number | null)[], times: number[]): Frame => ({ refId: 'A', name, labels: {}, times, values, step: 10 })

describe('the series with no value at the end of the range (10-K7)', () => {
  it('are counted, with the time of the oldest one\'s last value', () => {
    const requests = [{ kind: 'prometheus', refId: 'A', instant: false, end: 1000, step: 10 }]
    const result = { frames: [frame('old', [1], [500]), frame('now', [1], [990]), frame('nulls', [1, null], [600, 1000])] }
    expect(endedSeries(requests as never, result as never)).toEqual({ count: 2, oldest: 500 })
  })
  it('are none for an instant read', () => {
    expect(endedSeries([{ kind: 'prometheus', refId: 'A', instant: true, end: 1000, step: 10 }] as never, { frames: [frame('old', [1], [500])] } as never)).toBeNull()
  })
})
