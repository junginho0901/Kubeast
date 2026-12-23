import { describe, expect, it } from 'vitest'

import { panelShown } from './panelState'
import type { PanelRead } from './usePanelResult'

// What a panel tells the floating chat of the states this review added (Y-10): series that hold no value, and queries not sent
// because their store is not on the cluster. Names of states and letters only, never a value or a store name.

const frame = (values: Array<number | null>) => ({ refId: 'A', name: 'a', labels: {}, times: values.map((_, i) => i), values })
const read = (values: Array<number | null>): PanelRead => ({ result: { frames: [frame(values)], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }) as unknown as PanelRead

describe('panelShown: all null (4-15)', () => {
  it('says a time series of nothing but null holds no value', () => {
    expect(panelShown(read([null, null]), 'CPU', 'timeseries')).toMatchObject({ state: 'shown', series: 1, all_null: true })
  })

  it('says nothing when one value is there, or for another kind', () => {
    expect(panelShown(read([null, 3]), 'CPU', 'timeseries')).not.toHaveProperty('all_null')
    expect(panelShown(read([null, null]), 'CPU', 'stat')).not.toHaveProperty('all_null')
  })
})

describe('panelShown: queries whose store is not on the cluster (Q3)', () => {
  it('tells their letters and that the default store is read, and nothing without them', () => {
    const asked = panelShown(read([1]), 'Logs', 'logs', undefined, undefined, false, { missing: ['A'], defaultRead: false })
    expect(asked).toMatchObject({ source_missing: ['A'] })
    expect(asked).not.toHaveProperty('default_read')
    expect(panelShown(read([1]), 'Logs', 'logs', undefined, undefined, false, { missing: ['A'], defaultRead: true })).toMatchObject({ source_missing: ['A'], default_read: true })
    const none = panelShown(read([1]), 'Logs', 'logs', undefined, undefined, false, { missing: [], defaultRead: true })
    expect(none).not.toHaveProperty('source_missing')
    expect(none).not.toHaveProperty('default_read')
  })
})
