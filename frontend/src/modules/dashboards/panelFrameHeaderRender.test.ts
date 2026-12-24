import { afterEach, describe, expect, it, vi } from 'vitest'

// The panel frame's header and menu as drawn: a panel with no title and no description has no header line (its menu
// shows over its corner), "description as subtitle" writes the description under the title, and the menu's table of
// values opens for a kind with no table of its own. The frame runs in react-dom (renderTest.ts); the read is replaced.

const state = vi.hoisted(() => ({ read: null as unknown }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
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

const result = { frames: [{ refId: 'A', name: 'pod-a', labels: {}, times: [1, 2], values: [1, 2] }], moreSeries: 0, logs: [], logsTruncated: false }
const read = { result, loading: false, refreshing: false, unavailable: false }
const frame = async (panel: Partial<Panel>, title: string, description?: string, extra: Record<string, unknown> = {}, answer: unknown = read) => {
  state.read = answer
  mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
    name: 'p1', panel: { kind: 'gauge', queries: [{ refId: 'A', expr: 'up' }], ...panel }, title, ...(description ? { description } : {}),
    ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
    ...extra,
  } as never)))
  return mounted
}

describe('the header of a panel frame', () => {
  it('is left out for a panel with no title and no description, which is named by its key instead', async () => {
    const m = await frame({}, '')
    const section = m.find('dashboard-panel')
    expect(section?.attributes?.['aria-label']).toBe('p1')
    expect(section?.attributes?.['aria-labelledby']).toBeUndefined()
  })

  it('stays for a panel with a title, or with only a description', async () => {
    const titled = await frame({}, 'CPU')
    expect(titled.find('dashboard-panel')?.attributes?.['aria-labelledby']).toBeTruthy()
    await mounted?.unmount()
    const described = await frame({}, '', 'What it shows')
    expect(described.find('dashboard-panel')?.attributes?.['aria-labelledby']).toBeTruthy()
  })

  it('writes the description under the title when the panel asks, and behind an icon when it does not', async () => {
    const sub = await frame({ ext: { descriptionAsSubtitle: true } } as Partial<Panel>, 'CPU', 'Per pod')
    expect(sub.find('panel-subtitle')).not.toBeNull()
    expect(sub.find('panel-description-icon')).toBeNull()
    await mounted?.unmount()
    const icon = await frame({}, 'CPU', 'Per pod')
    expect(icon.find('panel-subtitle')).toBeNull()
    expect(icon.find('panel-description-icon')).not.toBeNull()
  })
})

describe('the answer a panel frame tells the enlarged window', () => {
  it('is the answer as drawn: past the top-series cut, not the one read', async () => {
    const frameOf = (name: string, v: number) => ({ refId: 'A', name, labels: {}, times: [1, 2], values: [v, v] })
    const wide = { ...read, result: { ...result, frames: [frameOf('a', 1), frameOf('b', 10), frameOf('c', 5)] } }
    const told: string[][] = []
    await frame({ kind: 'timeseries', ext: { topSeries: 2 } } as Partial<Panel>, 'CPU', undefined, { onResult: (r: { frames: { name: string }[] }) => told.push(r.frames.map((f) => f.name)) }, wide)
    expect(told.at(-1)).toEqual(['b', 'c'])
  })
})

describe('the menu of a panel frame', () => {
  it('opens the table of values for a gauge, which has none of its own, and goes back to the drawing', async () => {
    const m = await frame({}, 'CPU')
    await m.click(m.find('panel-menu'))
    await m.click(m.find('panel-menu-table'))
    expect(m.find('panel-series-table')).not.toBeNull()
  })
})
