// What a panel and a geomap show for a place table that cannot be read. The country table's chunk throws here.

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Panel } from '../model'
import { PANEL_BODIES } from '../panels/bodies'
import type { PanelResult } from '../panels/common'
import PanelFrame from '../PanelFrame'
import { mount, type Mounted } from '../renderTest'
import { loadPlaces } from './places'

const state = vi.hoisted(() => ({ read: null as unknown }))

vi.mock('./places/countries', () => { throw new Error('the chunk is gone') })
vi.mock('../panels/geomap/worldLand', () => { throw new Error('the chunk is gone') })
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('../screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('../usePanelResult', () => ({ usePanelResult: () => state.read }))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('../useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('../exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))

const frames = [{ refId: 'A', name: 'x', labels: { cc: 'KR' }, times: [1], values: [1] }]
const result = (readAt: number) => ({ frames, readKey: String(readAt), moreSeries: 0, logs: [], logsTruncated: false }) as unknown as PanelResult

let failedAt = 0
beforeAll(async () => {
  await loadPlaces(['countries'])
  failedAt = Date.now()
})

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('a place table that cannot be read', () => {
  it('is said under the panel', async () => {
    const panel = { kind: 'table', title: 'T', queries: [{ refId: 'A', expr: 'x', ext: { format: 'table' } }], transforms: [{ id: 'fieldLookup', options: { lookupField: 'cc' } }] } as unknown as Panel
    state.read = { result: result(1), loading: false, refreshing: false, unavailable: false, readAt: 1, readKey: '1' }
    mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
      name: 'p1', panel, title: 'T', ctx: { cluster: 'kind-a', fromMs: 0, toMs: 1000, scope: { variables: [], fromMs: 0, toMs: 1000 } },
    } as never)))
    expect(mounted.find('panel-notes')?.textContent).toContain('dashboards.panel.tableFailed')
  })

  it('is said under a map whose land outline cannot be read', async () => {
    const panel = { kind: 'geomap', ext: {}, options: {} } as unknown as Panel
    const placed = { ...result(1), frames: [{ refId: 'A', name: 'x', labels: { lat: '1', lon: '2' }, times: [1], values: [1] }] }
    mounted = await mount(createElement(PANEL_BODIES.geomap, { panel, title: '', result: placed, fromMs: 0, toMs: 1000, tableView: false }))
    await vi.waitFor(() => expect(mounted!.find('geomap-no-land')?.textContent).toBe('dashboards.geomap.noLand'))
  })

  it('is asked for by a map again only for an answer read after the failure', () => {
    const panel = { kind: 'geomap', ext: {}, options: { layers: [{ location: { mode: 'lookup', lookup: 'cc' } }] } } as unknown as Panel
    const draw = (readAt: number) => renderToStaticMarkup(createElement(PANEL_BODIES.geomap, { panel, title: '', result: result(readAt), fromMs: 0, toMs: 1000, tableView: false }))
    expect(draw(1)).toContain('data-testid="geomap-table-failed"')
    expect(draw(failedAt + 1000)).toContain('data-testid="panel-waiting"')
  })
})
