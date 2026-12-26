import { afterEach, describe, expect, it, vi } from 'vitest'

// The summary of a heatmap's dragged area says how many matched spans the search left out, and does not call an area
// whose spans were all left out empty.

const search = vi.hoisted(() => vi.fn())
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('../api', () => ({ traceApi: { search } }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({}) }))
vi.mock('../ai/analysis/useAnalysis', () => ({ useAnalysisAccess: () => true }))
vi.mock('./heatmapSelect', () => ({
  SEARCH_LIMIT: 20, SEARCH_SPANS: 3, presetsOf: () => [], windowOf: () => null, summarizeTraces: () => null,
  summaryPlan: () => ({ q: '{}', fromMs: 0, toMs: 60_000, scope: {} }),
}))

import { act, createElement } from 'react'

import { mount, type Mounted } from '../renderTest'
import { byTestId, propsOf, type FakeNode } from './fakeDom'
import HeatmapSelectBar from './HeatmapSelectBar'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

async function summarize(answer: unknown) {
  search.mockResolvedValue(answer)
  mounted = await mount(createElement(HeatmapSelectBar, { panel: {}, cluster: 'c1', grid: { times: [] }, frames: [], unit: 's', selection: { c0: 0, c1: 1, r0: 0, r1: 1 }, fromMs: 0, toMs: 60_000, onClose: () => undefined } as never))
  const container = (mounted as unknown as { container: FakeNode }).container
  await act(async () => { propsOf(byTestId(container, 'heatmap-summarize')!).onClick?.({}) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return (container as unknown as { textContent: string }).textContent
}

describe('a heatmap area whose matched spans were left out', () => {
  it('says how many, not that there are none', async () => {
    const said = await summarize({ traces: [], hidden: 4 })
    expect(said).toContain('dashboards.traces.hiddenSpans {"count":4}')
    expect(said).not.toContain('dashboards.heatSelect.none')
  })
  it('says none where nothing was left out', async () => {
    expect(await summarize({ traces: [] })).toContain('dashboards.heatSelect.none')
  })
})
