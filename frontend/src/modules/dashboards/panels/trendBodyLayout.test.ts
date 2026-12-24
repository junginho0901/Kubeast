import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, type FakeNode, type Mounted } from '@/testing/renderTest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))

import type { Panel } from '../model'
import TrendPanel from './TrendPanel'

// The not-rising notice of a trend panel stands under the plot inside the panel's own body. A plot that is as high as its
// panel with the notice written after it ran the notice out of the panel, over the query inspector under the body (the
// panel menu's Queries, the "p i" key): the plot and the notice are two rows of one column, the plot taking what is left.

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const frame = (name: string, values: number[], refId = 'A') => ({ refId, name, labels: { pod: name }, times: [1, 2, 3], values })

describe('the body of a trend panel', () => {
  it('keeps the not-rising notice in the column under the plot, and the plot to the room left', async () => {
    const panel = { kind: 'trend', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as unknown as Panel
    // the x series falls, so the lines are drawn in the order of its values and the panel says so
    const frames = [frame('x', [3, 2, 1]), frame('a', [10, 20, 30])]
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null,
      createElement(TrendPanel, { panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000 }))))
    await mounted.settle()
    const find = (id: string): FakeNode[] => (mounted as Mounted).findAll((n) => n.attributes['data-testid'] === id)
    const notice = find('trend-not-ascending')[0]
    const body = find('trend-body')[0]
    expect(notice).toBeDefined()
    expect(notice.parentNode).toBe(body)
    const column = String(body.attributes.class)
    expect(column).toContain('flex-col')
    expect(column).toContain('h-full')
    // the plot's own box sits in a row that takes the room left and may shrink below its content
    const holder = (find('trend-panel')[0].parentNode as FakeNode).parentNode as FakeNode
    expect(holder.parentNode).toBe(body)
    expect(String(holder.attributes.class)).toContain('flex-1')
    expect(String(holder.attributes.class)).toContain('min-h-0')
  })
})
