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

// A legend on the right with both y axes on the right: the plot grid (the plot, then the two axes) is the first child of the
// frame's row and the legend is its last child, so the axes stay beside the plot and the legend stands after them.

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const frame = (name: string, values: number[], refId: string) => ({ refId, name, labels: { pod: name }, times: [1, 2, 3], values })

describe('a trend panel with its legend on the right and its axes on the right', () => {
  it('keeps the plot grid first with the plot and both axes in order, and the legend last', async () => {
    const panel = {
      kind: 'trend',
      queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }],
      options: { legend: { placement: 'right' } },
      ext: { 'fieldConfig.defaults.custom': { axisPlacement: 'right' } },
      overrides: [{ matcher: { kind: 'byName', value: 'b0' }, set: { unit: 'percent' } }],
    } as unknown as Panel
    const frames = [frame('x', [1, 2, 3], 'A'), frame('a', [10, 20, 30], 'A'), frame('b0', [1, 2, 3], 'B')]
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null,
      createElement(TrendPanel, { panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 4000 }))))
    await mounted.settle()
    const find = (id: string): FakeNode[] => (mounted as Mounted).findAll((n) => n.attributes['data-testid'] === id)
    const grid = find('trend-panel')[0]
    const root = grid.parentNode as FakeNode
    expect(String(root.attributes.class)).toContain('flex-row')
    expect(String(root.attributes.class)).not.toContain('flex-col')
    const kids = root.childNodes as FakeNode[]
    expect(kids.length).toBe(2)
    expect(kids[0]).toBe(grid)
    // the plot grid may shrink below its content, so two axes and a legend on the right do not push the row wider than the panel
    expect(String(grid.attributes.class)).toContain('min-w-0')
    expect(String(grid.attributes.class)).toContain('flex-1')
    expect(kids[kids.length - 1]).not.toBe(grid)
    // the svg is column 1, the first axis column 2 and the second axis column 3
    expect(String(find('xy-y-axis')[0].style.gridColumn)).toBe('2')
    expect(String(find('xy-y2-axis')[0].style.gridColumn)).toBe('3')
  })
})
