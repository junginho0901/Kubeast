import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

import type { PanelProps } from './common'
import { seriesViewKey, variablesKey } from '../bigPicture'

// The time series panel gives the gate the view its choice is for (its queries and the length of its range), which
// SizeGate keeps "Show anyway" by (sizeGateView.test.ts).
const seen = vi.hoisted(() => ({ keys: [] as (string | undefined)[] }))
vi.mock('../SizeGate', () => ({
  default: (p: { viewKey?: string }) => {
    seen.keys.push(p.viewKey)
    return null
  },
}))

import GatedTimeseriesPanel from './GatedTimeseriesPanel'

const props = (queries: unknown, fromMs: number, toMs: number) =>
  ({ panel: { kind: 'timeseries', title: 'T', queries }, title: 'T', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs, toMs }) as unknown as PanelProps

describe('the gated time series panel', () => {
  it('gives the size gate the view of its queries and the length of its range', () => {
    const q = [{ refId: 'A', expr: 'up' }]
    seen.keys.length = 0
    renderToStaticMarkup(createElement(GatedTimeseriesPanel, props(q, 1_000_000, 4_600_000)))
    renderToStaticMarkup(createElement(GatedTimeseriesPanel, props(q, 1_030_000, 4_630_000)))
    renderToStaticMarkup(createElement(GatedTimeseriesPanel, props([{ refId: 'A', expr: 'down' }], 1_000_000, 4_600_000)))
    expect(seen.keys[0]).toBe(seriesViewKey(q, 1_000_000, 4_600_000))
    expect(seen.keys[1]).toBe(seen.keys[0])
    expect(seen.keys[2]).not.toBe(seen.keys[0])
  })

  it('gives another view for another value of a variable, which can give another number of series', () => {
    const q = [{ refId: 'A', expr: 'up{pod=~"$pod"}' }]
    const keyOf = (value: string[]) => {
      seen.keys.length = 0
      renderToStaticMarkup(createElement(GatedTimeseriesPanel, { ...props(q, 1_000_000, 4_600_000), variablesKey: variablesKey([{ name: 'pod', value }]) }))
      return seen.keys[0]
    }
    expect(keyOf(['web'])).toBe(keyOf(['web']))
    expect(keyOf(['web'])).not.toBe(keyOf(['$__all']))
  })
})
