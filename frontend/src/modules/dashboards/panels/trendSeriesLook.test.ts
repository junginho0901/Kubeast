import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, type Mounted } from '@/testing/renderTest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))

import type { Panel } from '../model'
import TrendPanel from './TrendPanel'

// A trend panel draws each series as the panel's draw settings say, with the settings an override sets for that series on top.

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const frame = (name: string, values: number[]) => ({ refId: 'A', name, labels: { pod: name }, times: [1, 2, 3], values })
const frames = [frame('x', [1, 2, 3]), frame('a', [10, 20, 30]), frame('b', [30, 20, 10])]

describe('the lines of a trend panel', () => {
  it('take the draw settings an override sets for one series, and the panel\'s for the others', async () => {
    const panel: Panel = {
      kind: 'trend',
      queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
      ext: { 'fieldConfig.defaults.custom': { lineWidth: 2 } },
      overrides: [{ matcher: { kind: 'byName', value: 'a' }, set: { 'custom.drawStyle': 'points' } }],
    } as unknown as Panel
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null,
      createElement(TrendPanel, { panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000 }))))
    await mounted.settle()
    const lines = mounted.findAll((n) => n.attributes['data-testid'] === 'trend-line')
    expect(lines.length).toBe(2)
    const drawn = (n: (typeof lines)[number]) => n.childNodes.filter((c) => c.nodeName === 'path').length
    const widthOf = (n: (typeof lines)[number]) => n.childNodes.map((c) => c.attributes['stroke-width'])
    // the series with the points-only override draws dots, no line; the other draws its line at the panel's width
    expect(lines.map(drawn)).toEqual([1, 1])
    expect(widthOf(lines[0])).toEqual(['5'])
    expect(widthOf(lines[1])).toEqual(['2'])
  })
})
