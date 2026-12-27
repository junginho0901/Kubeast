import { afterEach, describe, expect, it, vi } from 'vitest'

// A person whose reads are held to namespaces gets no data for a metric with no namespace label (kube-prometheus-stack's
// node_* carry the exporter's own). The panel says why in general words, which name no metric and say nothing of any
// namespace but the person's own; a person with the whole cluster, and a panel of another kind, get "No data" as before.
// The frame runs in react-dom with a few DOM parts (renderTest.ts); the read and the page it sits in are replaced.

const state = vi.hoisted(() => ({ read: null as unknown, limited: false, granted: false }))

// (the width note's two numbers are read, so its words carry them)
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { size?: string; asked?: string }) => (o?.asked ? `${key} ${o.size} for ${o.asked}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
  useBox: () => [{ current: null }, { width: 400, height: 200 }],
  usePanelHeight: () => 200,
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./usePanelResult', () => ({ usePanelResult: () => state.read }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return {
    useObsSources: () => ({ ...obsSourcesOf({
      cluster: 'kind-a', features: { prometheus: { enabled: true, namespaceLimited: state.limited }, logSearch: { enabled: true, clusters: ['kind-a'] } } as never, prometheus: { available: true } as never, can: () => true,
    }), grantLimited: state.granted }),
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

describe('a panel of a person limited to namespaces that does draw, or reads lines', () => {
  it('says the numbers are of their namespaces only (10-K4)', async () => {
    state.read = { ...empty, result: { frames: [{ refId: 'A', name: 'n', labels: {}, times: [1], values: [12] }], moreSeries: 0, logs: [], logsTruncated: false } }
    state.limited = true
    expect((await frame({ ...prom, kind: 'stat' })).find('panel-scoped')).not.toBeNull()
  })
  it('has no such mark for a person with the whole cluster', async () => {
    state.read = { ...empty, result: { frames: [{ refId: 'A', name: 'n', labels: {}, times: [1], values: [12] }], moreSeries: 0, logs: [], logsTruncated: false } }
    state.limited = false
    expect((await frame({ ...prom, kind: 'stat' })).find('panel-scoped')).toBeNull()
  })
  it('says only their namespaces were searched where no log line matched (11-LT-1)', async () => {
    state.read = empty
    state.limited = true
    const m = await frame({ kind: 'logs', title: 'l', queries: [{ refId: 'A', store: 'loki', expr: '{k8s_namespace_name="other"}' }] } as unknown as Panel)
    expect(m.text()).toContain('dashboards.panel.empty.limited')
  })
})

describe('a person limited to namespaces on a cluster with no metrics store', () => {
  const lines = { kind: 'logs', title: 'x', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] } as unknown as Panel
  const count = { kind: 'stat', title: 'x', queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({a="b"}[1m]))' }] } as unknown as Panel
  const drawn = { ...empty, result: { frames: [{ refId: 'A', name: 'n', labels: {}, times: [1], values: [12] }], moreSeries: 0, logs: [], logsTruncated: false } }
  it('is told only their namespaces were searched', async () => {
    state.read = empty
    state.limited = false
    state.granted = true
    expect((await frame(lines)).find('panel-empty-limited')).not.toBeNull()
    state.granted = false
  })
  it('has the mark on a number read from logs', async () => {
    state.read = drawn
    state.limited = false
    state.granted = true
    expect((await frame(count)).find('panel-scoped')).not.toBeNull()
    state.granted = false
  })
})

describe('the series that ended', () => {
  const ended = { ...empty, result: { frames: [{ refId: 'A', name: 'n', labels: {}, times: [1], values: [12], step: 10, end: 3600 }], moreSeries: 0, logs: [], logsTruncated: false } }
  const stat = { kind: 'stat', title: 'x', queries: [{ refId: 'A', expr: 'up' }] } as unknown as Panel
  it('are not told where the panel shows all values or a transformed table', async () => {
    state.read = ended
    state.limited = false
    expect((await frame(stat)).text()).toContain('dashboards.panel.seriesEnded')
    await mounted!.unmount()
    expect((await frame({ ...stat, options: { reduceOptions: { values: true } } } as unknown as Panel)).text()).not.toContain('seriesEnded')
    await mounted!.unmount()
    expect((await frame({ ...stat, kind: 'table', transforms: [{ id: 'reduce', options: {} }] } as unknown as Panel)).text()).not.toContain('seriesEnded')
  })
})

describe('a histogram transformation that widened its buckets', () => {
  it('says so under the panel', async () => {
    state.read = { ...empty, result: { frames: [{ refId: 'A', name: 'n', labels: {}, times: [1, 2], values: [0, 1e6] }], moreSeries: 0, logs: [], logsTruncated: false } }
    state.limited = false
    const m = await frame({ kind: 'table', title: 'x', queries: [{ refId: 'A', expr: 'up' }], transforms: [{ id: 'histogram', options: { bucketSize: 0.001 } }] } as unknown as Panel)
    expect(m.text()).toContain('dashboards.panel.bucketsWidened')
  })
  it('writes a small width as it is, not as 0', async () => {
    state.read = { ...empty, result: { frames: [{ refId: 'A', name: 'n', labels: {}, times: [1, 2], values: [0, 1] }], moreSeries: 0, logs: [], logsTruncated: false } }
    state.limited = false
    const m = await frame({ kind: 'table', title: 'x', queries: [{ refId: 'A', expr: 'up' }], transforms: [{ id: 'histogram', options: { bucketSize: 0.0001 } }] } as unknown as Panel)
    expect(m.text()).toContain(`${(0.0011).toLocaleString(undefined, { maximumSignificantDigits: 6 })} for ${(0.0001).toLocaleString(undefined, { maximumSignificantDigits: 6 })}`)
  })
})
