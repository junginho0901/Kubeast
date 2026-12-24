import { afterEach, describe, expect, it, vi } from 'vitest'

// A person whose reads are held to namespaces gets no data for a metric with no namespace label (kube-prometheus-stack's
// node_* carry the exporter's own). The panel says why in general words, which name no metric and say nothing of any
// namespace but the person's own; a person with the whole cluster, and a panel of another kind, get "No data" as before.
// The frame runs in react-dom with a few DOM parts (renderTest.ts); the read and the page it sits in are replaced.

const state = vi.hoisted(() => ({ read: null as unknown, limited: false }))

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
  return {
    useObsSources: () => obsSourcesOf({
      cluster: 'kind-a', features: { prometheus: { enabled: true, namespaceLimited: state.limited } } as never, prometheus: { available: true } as never, can: () => true,
    }),
  }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))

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

const empty = { result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
const frame = async (panel: Panel) => {
  mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
    name: 'p1', panel, title: 'Node CPU', ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
  } as never)))
  return mounted
}
const prom = { kind: 'timeseries', title: 'Node CPU', queries: [{ refId: 'A', expr: 'node_cpu_seconds_total' }] } as unknown as Panel

describe('an empty metric panel of a person limited to namespaces', () => {
  it('says in general words that a metric with no namespace label is not readable, naming no metric', async () => {
    state.read = empty
    state.limited = true
    const m = await frame(prom)
    expect(m.find('panel-no-data')).not.toBeNull()
    expect(m.text()).toContain('dashboards.panel.noDataLimited')
    expect(m.text()).not.toContain('node_cpu_seconds_total')
  })

  it('says nothing more to a person with the whole cluster', async () => {
    state.read = empty
    state.limited = false
    const m = await frame(prom)
    expect(m.find('panel-no-data')).not.toBeNull()
    expect(m.text()).not.toContain('noDataLimited')
  })

  it('says nothing more on a panel that reads no metric', async () => {
    state.read = empty
    state.limited = true
    const m = await frame({ kind: 'text', title: 'x', options: { content: 'x' } } as unknown as Panel)
    expect(m.text()).not.toContain('noDataLimited')
  })
})
