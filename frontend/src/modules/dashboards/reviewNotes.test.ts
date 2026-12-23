import { afterEach, describe, expect, it, vi } from 'vitest'

// The lines a panel writes under itself about its calculations, seen in the drawn frame (the read and the drawing body
// are replaced).

const state = vi.hoisted(() => ({ read: null as unknown }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({ usePanelResult: () => state.read }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/bodies', () => ({ PANEL_BODIES: new Proxy({}, { get: () => () => null }) }))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import type { Panel } from './model'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const result = { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [1, 2] }], moreSeries: 0, logs: [], logsTruncated: false }
const text = async (extra: Record<string, unknown>) => {
  state.read = { result, loading: false, refreshing: false, unavailable: false }
  const panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }], ...extra } as unknown as Panel
  mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
    name: 'p1', panel, title: 'CPU', ctx: { cluster: 'c', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
  } as never)))
  return (mounted as unknown as { container: { textContent: string } }).container.textContent
}

describe('the notes about calculations', () => {
  it('says delta is for counters, only where delta is asked', async () => {
    expect(await text({ options: { legend: { calcs: ['delta'] } } })).toContain('dashboards.panel.deltaCounter')
    await mounted?.unmount()
    expect(await text({ options: { legend: { calcs: ['max'] } } })).not.toContain('dashboards.panel.deltaCounter')
  })

  it('says which shown calculation is not worked out', async () => {
    expect(await text({ options: { legend: { calcs: ['nope'] } } })).toContain('dashboards.panel.calcsNotWorked')
  })

  it('says an override that compares with a calculation it cannot work out matches nothing, not that a dash is shown', async () => {
    const said = await text({ overrides: [{ matcher: { kind: 'byValue', value: { reducer: 'nope', op: 'gt', value: 1 } }, set: {} }] })
    expect(said).toContain('dashboards.panel.calcsNotMatched')
    expect(said).not.toContain('dashboards.panel.calcsNotWorked')
  })
})
