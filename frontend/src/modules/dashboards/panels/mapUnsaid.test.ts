import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import { appMapLayer, appMapView, toldOf, type AppMapAnswer } from '../appMap/appMap'
import AppMapView from '../appMap/AppMapView'
import type { Panel } from '../model'
import { addDashboardsStrings } from '../strings'
import type { CallEdge, CallsAnswer } from './consoleReads'
import { graphWindow } from './listKinds'
import { NoCalls } from './graphNotes'
import NodeGraphPanel, { GraphDrawing } from './NodeGraphPanel'
import { edgeLook, edgeNumbers, graphShown, layoutOf, nodeStats, pickedName, rankNodes, regroup } from './nodeGraph'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const end = (ns: string, kind: string, name: string) => ({ id: `${kind}/${ns}/${name}`, namespace: ns, kind, name })
const web = end('shop', 'Deployment', 'web')
const api = end('shop', 'Deployment', 'api')
const call = (over: Partial<CallEdge>): CallEdge => ({ from: web, to: api, sources: ['traces'], requests: 10, ...over })
const calls = (edges: CallEdge[], over: Partial<CallsAnswer> = {}): CallsAnswer => ({ available: true, sources: [{ source: 'traces', read: true }], paths: [], suspects: [], edges, edges_total: edges.length, ...over })
const wrap = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, el)))
const drawing = (c: CallsAnswer, unit: 'workload' | 'service' = 'workload') => wrap(createElement(GraphDrawing, { layout: layoutOf(c, { errorsOnly: false, unit }), calls: c }))

const app = (c: CallsAnswer): AppMapAnswer => ({ calls: c, nodes: [{ id: web.id, kind: 'Deployment', name: 'web', namespace: 'shop', status: 'Ready' }] as AppMapAnswer['nodes'], edges: [], forbidden: [] })
const appHtml = (c: CallsAnswer) => wrap(createElement(AppMapView, { cluster: 'c', namespace: 'shop', kind: 'Deployment', name: 'web', range: '1h', read: { data: app(c), error: null } as never }))

describe('79: calls by a service name matched to no workload', () => {
  const unplaced = { namespace: 'shop', service: 'web-svc' }
  const answer = calls([call({ from: api, to: unplaced })])
  it('are not said as "nothing called this app"', () => {
    const html = appHtml(answer)
    expect(html).not.toContain('Nothing called this app in this window.')
    expect(html).toContain('None matched to this app. Some calls here could not be matched to one workload, and may be this app')
  })
  it('are told to the chat', () => {
    const told = toldOf(appMapView(app(answer), web.id))
    expect(told).toMatchObject({ callers: 0, unmatched_calls: 1 })
    expect(appMapLayer('s', { cluster: 'c', namespace: 'shop', kind: 'Deployment', name: 'web', range: '1h' }, told).summary).toContain('1 call lines could not be matched to one workload')
  })
  it('leave a side with none of them as it was', () => {
    expect(appHtml(calls([]))).toContain('Nothing called this app in this window.')
  })
})

describe('80: a connection the network drops', () => {
  const dropped: CallEdge = { from: web, to: api, sources: ['network'], dropped: 7 }
  it('is a failing line, kept by errors only, with its count in words', () => {
    expect(edgeLook(dropped)).toMatchObject({ failing: true, token: 'state-warn' })
    expect(layoutOf(calls([dropped]), { errorsOnly: true }).edges).toHaveLength(1)
    const html = drawing(calls([dropped]))
    expect(html).toContain('<title>web calls api, 7 packets dropped by the network</title>')
    expect(edgeNumbers(layoutOf(calls([dropped]), { errorsOnly: false }).edges[0])).toBe('! drop 7')
  })
  it('keeps its count when lines are grouped or put in one App map box', () => {
    expect(regroup([dropped, dropped], 'service')[0].dropped).toBe(14)
    const view = appMapView(app(calls([dropped, { ...dropped }])), web.id)
    expect(view.callees.peers[0]).toMatchObject({ dropped: 14, failing: true })
    expect(appHtml(calls([dropped]))).toContain('7 packets dropped by the network')
  })
})

describe('100: a map cut at the limit, and lines whose failures were not read', () => {
  const unread = call({ errors: null, error_ratio: null })
  it('does not say all calls are shown of a cut answer', () => {
    const cut = calls([call({})], { truncated: true })
    for (const html of [drawing(cut), appHtml(cut)]) {
      expect(html).not.toContain('1 of 1 calls shown.')
      expect(html).toContain('The calls were cut at the limit: 1 shown, and there may be more.')
    }
    expect(toldOf(appMapView(app(cut), web.id)).calls_cut).toEqual({ shown: 1 })
    expect(graphShown({ askable: true, namespace: 'shop', calls: cut, layout: layoutOf(cut, { errorsOnly: false }), active: true, loading: false, error: null })).toMatchObject({ graph_cut: true })
  })
  it('draws an unread line apart from a well one, in words and in the line', () => {
    const html = drawing(calls([unread]))
    expect(html).toContain('<title>web calls api, 10 requests, failed calls not read</title>')
    expect(html).toContain('stroke-dasharray="1 4"')
    expect(html).toContain('Dotted lines (1): their failed calls were not read.')
    expect(appHtml(calls([unread]))).toContain('failed calls not read')
    expect(toldOf(appMapView(app(calls([unread])), web.id))).toMatchObject({ failures_not_read: 1 })
    expect(graphShown({ askable: true, namespace: 'shop', calls: calls([unread]), layout: layoutOf(calls([unread]), { errorsOnly: false }), active: true, loading: false, error: null })).toMatchObject({ graph_lines_unread: 1 })
  })
  it('a line that leaves its errors out is well, grouped or not', () => {
    expect(drawing(calls([call({})]), 'service')).not.toContain('not read')
    expect(regroup([call({})], 'service')[0].errors).toBeUndefined()
  })
})

describe('errors only with nothing known to have failed', () => {
  const panel = (c: CallsAnswer) => {
    const client = new QueryClient()
    const now = Date.now()
    const w = graphWindow(now - 3_600_000, now, now)
    client.setQueryData(['dashboards', 'nodegraph', 'c', 'shop', w.start, w.end], c)
    return wrap(createElement(QueryClientProvider, { client }, createElement(NodeGraphPanel, { panel: { kind: 'nodeGraph', options: { namespace: 'shop', errorsOnly: true } } as unknown as Panel, title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: now - 3_600_000, toMs: now, cluster: 'c', active: true })))
  }
  const said = 'No call is known to have failed in this window: not all calls or failures were read.'
  it('does not say none failed when failures, lines or a source were not read', () => {
    for (const c of [calls([call({ errors: null, error_ratio: null })]), calls([call({})], { truncated: true }), calls([call({})], { sources: [{ source: 'traces', read: false, reason: 'failed' }, { source: 'network', read: true }] })]) {
      const html = panel(c)
      expect(html).not.toContain('No call failed in this window.')
      expect(html).toContain(said)
    }
  })
  it('says none failed when all was read', () => {
    expect(panel(calls([call({})]))).toContain('No call failed in this window.')
  })
})

describe('two boxes of one name', () => {
  const pay = (ns: string) => ({ ...(ns ? { namespace: ns } : {}), service: 'pay' })
  const c = calls([call({ to: pay('a') }), call({ to: pay('b') })])
  it('say their Namespace in the box and its names', () => {
    const layout = layoutOf(c, { errorsOnly: false })
    const html = drawing(c)
    expect(html).toContain('>a · service<')
    expect(html).toContain('>b · service<')
    expect(html).toContain('<title>web calls a/pay, 10 requests</title>')
    expect(html).toContain('aria-label="Links for b/pay"')
    expect(pickedName(layout, { kind: 'node', id: 'service:a/pay' })).toBe('a/pay')
    // a name that stands alone stays as it was
    expect(html).toContain('>Deployment<')
  })
  it('say it on the App map boxes', () => {
    const html = appHtml(c)
    expect(html).toContain('service, Namespace a, 10 requests')
    expect(html).toContain('service, Namespace b, 10 requests')
  })
  it('say the Namespace is unknown for the one with none', () => {
    expect(drawing(calls([call({ to: pay('a') }), call({ to: pay('') })]))).toContain('>Namespace unknown')
  })
})

describe('79: ends that are not a service name, matched to no one workload', () => {
  const ends = [{ id: 'Service/shop/web', kind: 'Service', name: 'web', namespace: 'shop' }, { unnamed: true }, { namespace: 'shop' }, { namespace: 'shop', name: 'web-6d5f-abcde' }]
  it('are not said as "nothing called this app"', () => {
    for (const to of ends) {
      const answer = calls([call({ from: api, to })])
      expect(appHtml(answer), JSON.stringify(to)).not.toContain('Nothing called this app in this window.')
      expect(toldOf(appMapView(app(answer), web.id)), JSON.stringify(to)).toMatchObject({ unmatched_calls: 1 })
    }
  })
  it('leave out the ends that cannot be this app: outside, another namespace, another workload', () => {
    for (const to of [{ outside: 'world' }, { namespace: 'other' }, api]) expect(toldOf(appMapView(app(calls([call({ from: api, to })])), web.id))).not.toHaveProperty('unmatched_calls')
  })
})

describe('100: unread lines that errors only leaves out', () => {
  const failed = call({ to: end('shop', 'Deployment', 'db'), errors: 4, error_ratio: 0.4 })
  const unread = call({ errors: null, error_ratio: null })
  const told = (c: CallsAnswer) => graphShown({ askable: true, namespace: 'shop', calls: c, layout: layoutOf(c, { errorsOnly: true }), active: true, loading: false, error: null })
  it('are counted and told', () => {
    expect(told(calls([unread]))).toMatchObject({ graph_lines_unread: 1 })
    expect(told(calls([failed, unread]))).toMatchObject({ graph_lines_unread: 1 })
    const c = calls([failed, unread])
    const html = wrap(createElement(GraphDrawing, { layout: layoutOf(c, { errorsOnly: true }), calls: c }))
    expect(html).toContain('Lines not drawn whose failed calls were not read: 1.')
    expect(html).not.toContain('Dotted lines')
  })
  it('a cut answer with no known total is not said as 1 of 2', () => {
    const c = calls([failed, call({})], { truncated: true })
    const html = wrap(createElement(GraphDrawing, { layout: layoutOf(c, { errorsOnly: true }), calls: c }))
    expect(html).not.toContain('1 of 2 calls shown.')
    expect(html).toContain('The calls were cut at the limit: 1 shown, and there may be more.')
  })
})

describe('100: a box with an unread line', () => {
  const layout = () => layoutOf(calls([call({ errors: null, error_ratio: null })]), { errorsOnly: false })
  it('counts it beside the failing ones, in the box words and the ranking', () => {
    expect(nodeStats(layout(), web.id)).toMatchObject({ failing: 0, unread: 1 })
    expect(rankNodes(layout())[0]).toMatchObject({ unread: 1 })
  })
})

describe('80: the no_drop_metric note of the network source', () => {
  const c = calls([call({ sources: ['network'], connections: 3 })], { sources: [{ source: 'network', read: true, notes: ['no_drop_metric'] }] })
  it('keeps "no call failed" unsaid and is shown and told', () => {
    const client = new QueryClient()
    const now = Date.now()
    const w = graphWindow(now - 3_600_000, now, now)
    client.setQueryData(['dashboards', 'nodegraph', 'c', 'shop', w.start, w.end], c)
    const html = wrap(createElement(QueryClientProvider, { client }, createElement(NodeGraphPanel, { panel: { kind: 'nodeGraph', options: { namespace: 'shop', errorsOnly: true } } as unknown as Panel, title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: now - 3_600_000, toMs: now, cluster: 'c', active: true })))
    expect(html).not.toContain('No call failed in this window.')
    expect(html).toContain('Dropped packets were not read')
    expect(drawing(c)).toContain('Dropped packets were not read')
    expect(appHtml(c)).toContain('Dropped packets were not read')
    expect(toldOf(appMapView(app(c), web.id)).unread).toEqual(['network: no_drop_metric (dropped packets not read)'])
  })
})

describe('boxes with no name, and long namespaces', () => {
  it('name an unnamed end in words, never "//"', () => {
    const html = drawing(calls([call({ to: { unnamed: true } })]))
    expect(html).not.toContain('//<')
    expect(html).not.toContain('calls //')
    expect(html).toContain('web calls Peer the source did not name, 10 requests')
  })
  it('keeps the ends of two namespaces that share a long start', () => {
    const html = drawing(calls([call({ to: { namespace: 'payments-production-eu', service: 'pay' } }), call({ to: { namespace: 'payments-production-us', service: 'pay' } })]))
    expect(html).toMatch(/>payments-[^<]*-eu</)
    expect(html).toMatch(/>payments-[^<]*-us</)
  })
})

describe('a peer the grant leaves only the Namespace of', () => {
  const only = { namespace: 'payments' }
  const c = calls([call({ to: only })])
  it('is named by its Namespace in the node graph', () => {
    const html = drawing(c)
    expect(html).not.toContain('Peer the source did not name')
    expect(html).toContain('<title>web calls payments, 10 requests</title>')
    expect(html).toContain('>payments</text>')
    expect(html).toContain('>namespace</text>')
  })
  it('is named by its Namespace on the App map', () => {
    const html = appHtml(c)
    expect(html).not.toContain('Peer the source did not name')
    expect(html).toContain('title="payments">payments</span>')
    expect(html).toContain('namespace, 10 requests')
  })
})

describe('the no_tcp_metric note of the network source', () => {
  const c = calls([call({ from: api, to: end('shop', 'Deployment', 'db') })], { sources: [{ source: 'traces', read: true }, { source: 'network', read: true, notes: ['no_tcp_metric'] }] })
  it('keeps "nothing called this app" unsaid and is shown and told', () => {
    const html = appHtml(c)
    expect(html).not.toContain('Nothing called this app in this window.')
    expect(html).toContain('None in what was read. Connections were not read, see below.')
    expect(html).toContain('Connections were not read:')
    expect(drawing(c)).toContain('Connections were not read:')
    expect(toldOf(appMapView(app(c), web.id)).unread).toEqual(['network: no_tcp_metric (connections not read)'])
  })
  it('keeps a service map with no line from saying there are no calls', () => {
    const empty = { ...c, edges: [], edges_total: 0 }
    const html = wrap(createElement(NoCalls, { calls: empty, testId: 'x' }))
    expect(html).toContain('No calls between services in what was read. Connections were not read, see below.')
  })
})
