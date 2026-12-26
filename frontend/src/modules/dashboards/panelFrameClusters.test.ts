import { afterEach, describe, expect, it, vi } from 'vitest'

// The panel of several clusters as drawn: the frame with its real read (usePanelResult), so what the screen keeps and what
// it takes down is what the body is given. Each cluster's store answers from `store`; the frame runs in react-dom with a
// few DOM parts (renderTest.ts).

const state = vi.hoisted(() => ({
  store: {} as Record<string, number>,
  asked: 0,
  body: null as null | Array<{ name: string; labels: Record<string, string> }>,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.cluster ? `${key} ${String(o.cluster)}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/bodies', () => ({
  PANEL_BODIES: new Proxy({}, { get: () => (props: { result: { frames: never } }) => { state.body = props.result.frames; return null } }),
}))
vi.mock('./queries', async (original) => ({
  ...(await original<typeof import('./queries')>()),
  runRequest: async (r: { cluster: string; refId: string }) => {
    state.asked++
    // b answers after a, so the screen is drawn once between the two
    if (r.cluster === 'b') await new Promise((resolve) => setTimeout(resolve, 50))
    const status = state.store[r.cluster]
    if (status !== 200) throw Object.assign(new Error('no'), { response: { status, data: { detail: 'no' } } })
    return { frames: [{ refId: r.refId, name: 'up', labels: { job: 'api' }, times: [1, 2], values: [1, 2] }], moreSeries: 0 }
  },
}))

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import type { Panel } from './model'

let mounted: Mounted | null = null
let client = new QueryClient()
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.body = null
  client = new QueryClient()
})

const panel = { kind: 'timeseries', title: 'Up', queries: [{ refId: 'A', expr: 'up' }] } as unknown as Panel
const frame = (ids: string[], toMs = 3_600_000, shown: Panel = panel) => createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(PanelFrame, {
  name: 'p1', panel: shown, title: 'Up',
  ctx: { range: 'now-1h', cluster: ids[0], ...(ids.length > 1 ? { clusters: ids.map((id) => ({ id, name: id.toUpperCase() })) } : {}), fromMs: 0, toMs, scope: { variables: [], fromMs: 0, toMs } },
} as never)))
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)) })
const settle = async () => { for (let i = 0; i < 3; i++) await wait(30) }
const drawn = () => state.body?.map((f) => f.labels.cluster ?? '') ?? []
const notes = () => mounted!.findAll((n) => n.attributes['data-testid'] === 'panel-cluster-note').map((n) => n.textContent)
const refresh = async () => { await act(async () => { void client.refetchQueries(); await new Promise((resolve) => setTimeout(resolve, 20)) }); await settle() }

describe('a panel of several clusters', () => {
  it('says the cluster that gave nothing, and takes down the series of one refused or left out', async () => {
    state.store = { a: 200, b: 200 }
    mounted = await mount(frame(['a', 'b']))
    await settle()
    expect(drawn()).toEqual(['a', 'b'])
    expect(notes()).toEqual([])

    // out of reach: its series stay, said to be old
    state.store = { a: 200, b: 503 }
    await refresh()
    expect(drawn()).toEqual(['a', 'b'])
    expect(notes()).toEqual(['dashboards.panel.clusterOld'])

    state.store = { a: 200, b: 403 }
    await refresh()
    expect(drawn()).toEqual(['a'])
    expect(notes()).toEqual(['dashboards.panel.clusterRefused B'])

    state.store = { a: 200, b: 200 }
    await refresh()
    expect(drawn()).toEqual(['a', 'b'])
    state.store = { a: 200, b: 503 }
    await refresh()
    await mounted.render(frame(['a']))
    await settle()
    expect(drawn()).toEqual([''])
  })

  it('keeps saying that a failed cluster\'s values are old while the next read is on its way', async () => {
    state.store = { a: 200, b: 200 }
    mounted = await mount(frame(['a', 'b']))
    await settle()
    state.store = { a: 200, b: 503 }
    await mounted.render(frame(['a', 'b'], 4_200_000))
    await settle()
    expect(notes()).toEqual(['dashboards.panel.clusterOld'])
    // a refresh moves the range: every read is new, and b has not answered yet
    await mounted.render(frame(['a', 'b'], 4_800_000))
    await wait(10)
    expect(drawn()).toEqual(['a', 'b'])
    expect(notes()).toEqual(['dashboards.panel.clusterOld'])
    await settle()
  })

  it('reads nothing for a panel that draws one cluster', async () => {
    state.asked = 0
    state.store = { a: 200, b: 200 }
    mounted = await mount(frame(['a', 'b'], 3_600_000, { ...panel, kind: 'candlestick' } as Panel))
    await settle()
    expect(state.asked).toBe(0)
    expect(mounted.find('panel-one-cluster')).not.toBeNull()
  })

  it('says that one number adds the clusters up', async () => {
    state.store = { a: 200, b: 200 }
    mounted = await mount(frame(['a', 'b'], 3_600_000, { ...panel, kind: 'slo' } as Panel))
    await settle()
    expect(mounted.find('panel-notes')?.textContent).toContain('dashboards.panel.clustersAdded')
  })

  it('says a histogram adds the clusters up only where it combines the series', async () => {
    state.store = { a: 200, b: 200 }
    mounted = await mount(frame(['a', 'b'], 3_600_000, { ...panel, kind: 'histogram' } as Panel))
    await settle()
    expect(mounted.find('panel-notes')?.textContent ?? '').not.toContain('dashboards.panel.clustersAdded')
    await mounted.render(frame(['a', 'b'], 3_600_000, { ...panel, kind: 'histogram', options: { combine: true } } as unknown as Panel))
    await settle()
    expect(mounted.find('panel-notes')?.textContent).toContain('dashboards.panel.clustersAdded')
  })
})
