import { afterEach, describe, expect, it, vi } from 'vitest'

// What a panel's frame sends and draws where the cluster lacks a log store: the requests it hands the read, the quiet line,
// the queries of other stores that still draw, and a canvas of fixed shapes with no query of its own to wait for. The frame
// runs in react-dom (renderTest.ts); the read, the cluster's sources and the drawing bodies are replaced.

const state = vi.hoisted(() => ({
  read: null as unknown,
  asked: null as null | Array<Record<string, unknown>>,
  features: { prometheus: { enabled: true } } as Record<string, unknown> | undefined,
  traceStore: 'tempo' as string | null,
  logStore: 'loki' as string,
  body: { last: null as null | Record<string, unknown> },
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./usePanelResult', () => ({ usePanelResult: (requests: Array<Record<string, unknown>>) => { state.asked = requests; return state.read } }))
vi.mock('./useLogStore', () => ({ useLogStore: () => state.logStore }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => state.traceStore }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: 'kind-a', features: state.features as never, prometheus: { available: true }, permissionsReady: true, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/bodies', () => ({
  PANEL_BODIES: new Proxy({}, { get: () => (props: Record<string, unknown>) => { state.body.last = props; return null } }),
}))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import type { Panel } from './model'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.body.last = null
  state.asked = null
  state.features = { prometheus: { enabled: true } }
  state.traceStore = 'tempo'
  state.logStore = 'loki'
})

const empty = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }
const drawn = { frames: [{ refId: 'B', name: 'up', labels: {}, times: [1, 2], values: [1, 2] }], moreSeries: 0, logs: [], logsTruncated: false }
const read = (result: unknown) => ({ result, loading: false, refreshing: false, unavailable: false })
const frame = async (panel: unknown) => {
  mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
    name: 'p1', panel: panel as Panel, title: 'T',
    ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
  } as never)))
  return mounted
}

describe('a panel on a cluster with no log store', () => {
  const logQuery = { refId: 'A', store: 'loki', expr: '{app="x"}' }

  it('asks nothing for a panel that reads only the log store, and says there is no store', async () => {
    state.read = read(empty)
    const m = await frame({ kind: 'logs', queries: [logQuery] })
    expect(state.asked).toEqual([])
    expect(m.find('panel-no-store')?.attributes['data-store']).toBe('logs')
    expect(m.find('panel-error')).toBeNull()
  })

  it('does not send the log query of a panel that also reads Prometheus, and draws the Prometheus one', async () => {
    state.read = read(drawn)
    const m = await frame({ kind: 'timeseries', queries: [{ ...logQuery, expr: 'sum(count_over_time({app="x"}[1m]))' }, { refId: 'B', expr: 'up' }] })
    expect((state.asked ?? []).map((r) => [r.refId, r.kind])).toEqual([['A', 'skipped'], ['B', 'prometheus']])
    expect(state.body.last).not.toBeNull()
    expect(m.find('panel-no-store')).toBeNull()
    expect(m.text()).toContain('dashboards.panel.skippedStoreOff')
  })

  it('sends the log query again where the cluster has the store', async () => {
    state.features = { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: ['kind-a'] } }
    state.read = read(empty)
    await frame({ kind: 'logs', queries: [logQuery] })
    expect((state.asked ?? []).map((r) => r.kind)).toEqual(['logs'])
  })
})

describe('a traces panel before the cluster has said what it has', () => {
  const traces = { kind: 'traces', queries: [{ refId: 'A', store: 'tempo', expr: 'abcdef0123456789abcdef0123456789' }] }

  it('asks nothing until the answer is in, then asks', async () => {
    state.features = undefined
    state.traceStore = null
    state.read = read(empty)
    const waiting = await frame(traces)
    expect(state.asked).toEqual([])
    expect(waiting.find('panel-waiting')).not.toBeNull()
    expect(waiting.find('panel-no-data')).toBeNull()
    await mounted?.unmount()
    state.features = { prometheus: { enabled: true }, traceStore: { enabled: true, clusters: ['kind-a'] } }
    state.traceStore = 'tempo'
    await frame(traces)
    expect((state.asked ?? []).map((r) => r.kind)).toEqual(['trace'])
  })
})

describe('a traces panel whose trace read answered 404', () => {
  const traces = { kind: 'traces', queries: [{ refId: 'A', store: 'tempo', expr: 'abcdef0123456789abcdef0123456789' }] }
  const answered = async (detail: string) => {
    state.features = { prometheus: { enabled: true }, traceStore: { enabled: true, clusters: ['kind-a'] } }
    state.read = { result: null, loading: false, refreshing: false, unavailable: false, error: Object.assign(new Error('x'), { response: { status: 404, data: { detail } } }) }
    return frame(traces)
  }

  it('says the trace is missing only where the store answered that', async () => {
    const m = await answered('trace not found')
    expect(m.find('panel-trace-not-found')).not.toBeNull()
  })

  it.each([
    'trace store "gone" is not registered on this cluster (it has: main)',
    "the trace store's Service tempo/tempo is not in this cluster: not served by this trace store",
  ])('says why no store was read, not that the trace is missing: %s', async (detail) => {
    const m = await answered(detail)
    expect(m.find('panel-trace-not-found')).toBeNull()
    expect(m.find('panel-error')).not.toBeNull()
  })
})

describe('a canvas panel of fixed shapes', () => {
  const canvas = (queries: unknown) => ({ kind: 'canvas', queries, options: { root: { elements: [] } } })

  it('draws its elements with no query, and with the empty one Grafana leaves in its targets', async () => {
    for (const queries of [[], [{ refId: 'A', store: 'prometheus', expr: '' }]]) {
      state.read = read(empty)
      const m = await frame(canvas(queries))
      expect(state.body.last).not.toBeNull()
      expect(m.find('panel-no-data')).toBeNull()
      await mounted?.unmount()
      state.body.last = null
    }
  })

  it('reads a canvas whose only visible query is an expression over a hidden one', async () => {
    state.read = read(empty)
    const queries = [{ refId: 'A', store: 'prometheus', expr: 'up', hide: true }, { refId: 'B', store: 'prometheus', expr: '', ext: { datasource: { uid: '__expr__' }, type: 'math', expression: '$A*2' } }]
    await frame(canvas(queries))
    expect(state.body.last).toBeNull()
    expect((state.asked ?? []).map((r) => r.refId)).toContain('A')
  })

  it('still reads a canvas that has a query with an expression', async () => {
    state.read = read(empty)
    const m = await frame(canvas([{ refId: 'A', store: 'prometheus', expr: 'up' }]))
    expect(state.body.last).toBeNull()
    expect(m.find('panel-no-data')).not.toBeNull()
  })
})

describe('a panel on a store whose scrape interval is set', () => {
  const rate = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'rate(x_total[$__rate_interval])' }] }

  it('sends a window of four scrapes', async () => {
    state.features = { prometheus: { enabled: true, scrapeIntervals: { '': '1m' } } }
    state.read = read(empty)
    await frame(rate)
    expect((state.asked ?? []).map((r) => [r.expr, r.step])).toEqual([['rate(x_total[4m0s])', 60]])
  })
})

describe('a panel of a cluster whose list of stores was not read', () => {
  const unread = { enabled: true, clusters: [], clustersUnread: true }
  const panels = [
    { kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{app="x"}' }] },
    { kind: 'traces', queries: [{ refId: 'A', store: 'tempo', expr: 'abcdef0123456789abcdef0123456789' }] },
    { kind: 'table', queries: [{ refId: 'A', store: 'tempo', expr: '{ status = error }' }] },
  ]

  it('sends nothing, says it was not read and does not say there is no store', async () => {
    for (const panel of panels) {
      state.features = { prometheus: { enabled: true }, logSearch: unread, traceStore: unread }
      state.logStore = 'unreadable'
      state.traceStore = 'unreadable'
      state.read = read(empty)
      const m = await frame(panel)
      expect((state.asked ?? []).map((r) => [r.kind, r.reason]), panel.kind).toEqual([['skipped', 'storeUnreadable']])
      expect(m.find('panel-no-store'), panel.kind).toBeNull()
      await mounted?.unmount()
    }
  })
})
