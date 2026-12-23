import { afterEach, describe, expect, it, vi } from 'vitest'

// 9-0 Q3 as the panel frame draws it: a query that names a store the cluster does not list is not sent, the panel says so with the
// stores there, "Read from the default store" reads it without the name on this screen only (a second press turns it off, another
// cluster asks again), and nothing is saved. The reads are stood in for: what the frame hands them is what is asserted.

const state = vi.hoisted(() => ({
  told: [] as Array<Record<string, unknown>>,
  sent: [] as Array<Record<string, unknown>>,
  stores: ['app', 'vl-main'] as string[],
  logs: 'on' as 'on' | 'off',
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.there !== undefined ? `${key}|${String(o.there)}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./usePanelResult', () => ({
  usePanelResult: (requests: Array<Record<string, unknown>>) => {
    state.sent = requests
    return { result: null, loading: false, refreshing: false, unavailable: false }
  },
}))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', () => ({
  useObsSources: () => ({
    logs: { state: state.logs, stores: ['loki'], readable: true, choices: state.stores.map((name, i) => ({ name, kind: 'loki', default: i === 0, shared: false, nodeGraph: false })) },
    traces: { state: 'off', stores: [], readable: true, metricsQuery: false, nodeGraph: false, choices: [] },
    metrics: { state: 'unknown', namespaceLimited: false, shared: false, choices: [] },
  }),
}))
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
  state.stores = ['app', 'vl-main']
  state.logs = 'on'
})

const panel = { kind: 'logs', title: 'Logs', queries: [{ refId: 'A', store: 'loki', source: 'audit', expr: '{app="x"}' }] } as unknown as Panel
const frame = (cluster: string) => createElement(MemoryRouter, null, createElement(PanelFrame, {
  name: 'p1', panel, title: 'Logs', tell: (_name: string, shown: Record<string, unknown>) => { state.told.push(shown) },
  ctx: { cluster, fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
} as never))
const reasons = () => state.sent.map((r) => (r.kind === 'skipped' ? `skipped:${String(r.reason)}` : `${String(r.kind)}${'source' in r ? `:${String(r.source)}` : ''}`))

describe('a panel query that names a store the cluster does not list', () => {
  it('is not sent, names the stores there, and offers the default store', async () => {
    mounted = await mount(frame('c1'))
    expect(reasons()).toEqual(['skipped:sourceMissing'])
    expect(mounted.find('panel-source-missing')?.textContent).toContain('dashboards.panel.sourceMissing|app, vl-main')
    expect(mounted.find('panel-read-default-source')).not.toBeNull()
  })

  it('reads from the default store after the press, and the second press turns it off', async () => {
    mounted = await mount(frame('c1'))
    await mounted.click(mounted.find('panel-read-default-source'))
    expect(reasons()).toEqual(['logs'])
    expect(mounted.find('panel-source-missing')?.attributes['data-default-read']).toBe('true')
    await mounted.click(mounted.find('panel-read-default-source'))
    expect(reasons()).toEqual(['skipped:sourceMissing'])
  })

  it('tells the chat the letters of the queries not sent, and that the default store is read once the button is pressed (Y-10)', async () => {
    state.told = []
    mounted = await mount(frame('c1'))
    expect(state.told.at(-1)).toMatchObject({ source_missing: ['A'] })
    expect(state.told.at(-1)).not.toHaveProperty('default_read')
    await mounted.click(mounted.find('panel-read-default-source'))
    expect(state.told.at(-1)).toMatchObject({ source_missing: ['A'], default_read: true })
    expect(JSON.stringify(state.told)).not.toContain('audit')
  })

  it('asks for the explanation with the queries read from the default store, so it reads what is drawn', async () => {
    const explain = vi.fn()
    const withExplain = createElement(MemoryRouter, null, createElement(PanelFrame, {
      name: 'p1', panel, title: 'Logs', actions: { explain },
      ctx: { cluster: 'c1', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
    } as never))
    mounted = await mount(withExplain)
    const press = async () => {
      await mounted!.click(mounted!.find('panel-menu'))
      await mounted!.click(mounted!.find('panel-menu-explain'))
    }
    await press()
    expect(explain.mock.lastCall?.[0]).toBeUndefined()
    await mounted.click(mounted.find('panel-read-default-source'))
    await press()
    expect(explain.mock.lastCall?.[0]).toEqual(['A'])
  })

  it('asks again on another cluster (the consent is for the cluster it was given on)', async () => {
    mounted = await mount(frame('c1'))
    await mounted.click(mounted.find('panel-read-default-source'))
    expect(reasons()).toEqual(['logs'])
    await mounted.render(frame('c2'))
    expect(reasons()).toEqual(['skipped:sourceMissing'])
  })

  it('says only what was not sent when the cluster lists no store to name (G\'-3)', async () => {
    state.stores = []
    mounted = await mount(frame('c1'))
    expect(mounted.find('panel-source-missing')?.textContent).toContain('dashboards.panel.sourceMissingNoList')
    expect(mounted.find('panel-source-missing')?.textContent).not.toContain('dashboards.panel.sourceMissing|')
  })

  it('has no button where the cluster has no log store at all, and none when the name is listed', async () => {
    state.logs = 'off'
    mounted = await mount(frame('c1'))
    expect(mounted.find('panel-read-default-source')).toBeNull()
    await mounted.unmount()
    state.logs = 'on'
    state.stores = ['audit']
    mounted = await mount(frame('c1'))
    expect(mounted.find('panel-read-default-source')).toBeNull()
    expect(reasons()).toEqual(['logs:audit'])
  })
})
