import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))

import { DRAWN_KINDS } from '../model'
import FramesTable from './FramesTable'
import { FRAME_TABLE_KINDS, framesTableOf, hasTableView, OWN_TABLE_KINDS } from './frameTables'
import type { PanelResult } from './common'

// "Inspect data": the panel menu's table of values is offered for every kind that reads series, not for the time series alone.

const result: PanelResult = { frames: [{ refId: 'A', name: 'pod-a', labels: {}, times: [1, 2, 3], values: [1, 5, 3] }], moreSeries: 0, logs: [], logsTruncated: false }

describe('the table of values in the panel menu', () => {
  it('is offered for the flame graph, the native histogram and each kind that reads series', () => {
    for (const k of ['timeseries', 'flamegraph', 'nativehistogram', 'stat', 'gauge', 'bargauge', 'heatmap', 'histogram', 'barchart', 'piechart', 'state-timeline', 'status-history', 'trend', 'xychart', 'candlestick']) expect(hasTableView(k)).toBe(true)
  })

  it('is not offered for text, logs, traces, the table itself or the list kinds', () => {
    for (const k of ['text', 'logs', 'traces', 'table', 'dashlist', 'annolist', 'alertlist']) expect(hasTableView(k)).toBe(false)
  })

  it('draws its own table only where the body has none', () => {
    for (const k of OWN_TABLE_KINDS) expect(framesTableOf(k)).toBe(false)
    for (const k of FRAME_TABLE_KINDS) expect(framesTableOf(k)).toBe(true)
    for (const k of [...OWN_TABLE_KINDS, ...FRAME_TABLE_KINDS]) expect((DRAWN_KINDS as readonly string[]).includes(k)).toBe(true)
  })

  it('lists each series with its last, smallest, largest and mean value', () => {
    const html = renderToStaticMarkup(createElement(FramesTable, { panel: { kind: 'gauge' }, title: 'Load', result }))
    expect(html).toContain('pod-a')
    expect(html).toContain('data-testid="panel-series-table"')
    expect(html).toContain('>3<')
    expect(html).toContain('>5<')
  })
})
