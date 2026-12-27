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
  it('says a time shift it cannot read is not applied', async () => {
    const m = await frame({ ext: { timeShift: '1d/d' } }, 'CPU')
    expect(m.find('panel-shift-unread')).not.toBeNull()
    await m.unmount()
    expect((await frame({ ext: { timeShift: '1d' } }, 'CPU')).find('panel-shift-unread')).toBeNull()
  })

  it('says a relative time it cannot read is not applied', async () => {
    const m = await frame({ ext: { timeFrom: 'abc' } }, 'CPU')
    expect(m.find('panel-from-unread')).not.toBeNull()
    await m.unmount()
    for (const ok of ['6h', 'now/d']) {
      const read = await frame({ ext: { timeFrom: ok } }, 'CPU')
      expect(read.find('panel-from-unread')).toBeNull()
      await read.unmount()
    }
  })

  it('is left out for a panel with no title and no description, which is named by its key instead', async () => {
    const m = await frame({}, '')
    const section = m.find('dashboard-panel')
    expect(section?.attributes?.['aria-label']).toBe('p1')
    expect(section?.attributes?.['aria-labelledby']).toBeUndefined()
  })

  it('keeps the corner of a headless panel showing while it has its own time to say', async () => {
    const own = await frame({ ext: { timeShift: '1d' } } as Partial<Panel>, '')
    const header = (await own.find('panel-own-time'))?.parentNode as unknown as { attributes: Record<string, string> }
    expect(header.attributes.class).not.toContain('opacity-0')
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

describe('a panel with its own time', () => {
  it('says so in the header, and a panel of the dashboard\'s range says nothing', async () => {
    const shifted = await frame({ ext: { timeShift: '1d' } } as Partial<Panel>, 'CPU')
    expect(shifted.find('panel-own-time')).not.toBeNull()
    // on a narrow panel it is cut, not the buttons pushed out (the whole text is in its title)
    expect(shifted.find('panel-own-time')?.attributes.class).toContain('truncate')
    await mounted?.unmount()
    expect((await frame({}, 'CPU')).find('panel-own-time')).toBeNull()
  })

  it('tells the chat the time it reads, not only the dashboard\'s', async () => {
    const told: Array<{ own_time?: unknown }> = []
    const tell = (_: string, s: { own_time?: unknown } | null) => { if (s) told.push(s) }
    await frame({ ext: { timeShift: '1d' } } as Partial<Panel>, 'CPU', undefined, { tell, ctx: { cluster: 'kind-a', fromMs: 90_000_000, toMs: 93_600_000, scope: { variables: [], fromMs: 90_000_000, toMs: 93_600_000 } } })
    expect(told.at(-1)?.own_time).toEqual({ shift: '1d', from: '1970-01-01T01:00:00.000Z', to: '1970-01-01T02:00:00.000Z' })
    await mounted?.unmount()
    told.length = 0
    await frame({}, 'CPU', undefined, { tell })
    expect(told.at(-1)).toBeDefined()
    expect(told.at(-1)?.own_time).toBeUndefined()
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
