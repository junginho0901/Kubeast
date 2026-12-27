import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en.json'
import { peerText, sideOf } from '../appMap/appMap'
import { addDashboardsStrings } from '../strings'
import type { CallEdge, CallsAnswer } from './consoleReads'
import { GraphDrawing } from './NodeGraphPanel'
import { edgeNumbers, endId, layoutOf, mergedByName, regroup } from './nodeGraph'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const end = (ns: string, kind: string, name: string) => ({ id: `${kind}/${ns}/${name}`, namespace: ns, kind, name })
const call = (from: string, to: string, over: Partial<CallEdge>): CallEdge => ({ from: end('shop', 'Deployment', from), to: end(to === 'db' ? 'data' : 'shop', 'Deployment', to), sources: ['traces'], ...over })
const calls = (edges: CallEdge[]): CallsAnswer => ({ available: true, sources: [{ source: 'traces', read: true }], paths: [], suspects: [], edges, edges_total: edges.length })

// The route gives errors and error_ratio as null when the failed calls were not read, and leaves them out when none failed.
describe('calls grouped into one line when the failed calls of some were not read', () => {
  const known = call('web', 'db', { requests: 100, errors: 40, error_ratio: 0.4 })
  const unknown = call('api', 'db', { requests: 900, errors: null, error_ratio: null })
  const group = (edges: CallEdge[]) => layoutOf(calls(edges), { errorsOnly: false, unit: 'namespace' }).edges[0]

  it('says no failure count and no rate, never one that counts the unread calls as succeeded', () => {
    expect(group([known, unknown])).toMatchObject({ requests: 1000, errors: null, ratio: null })
  })

  it('keeps the line failing, critical only when the failed calls read are enough by themselves', () => {
    expect(group([known, unknown])).toMatchObject({ failing: true, token: 'state-warn' })
    expect(group([call('web', 'db', { requests: 100, errors: 90, error_ratio: 0.9 }), call('api', 'db', { requests: 100, errors: null, error_ratio: null })]))
      .toMatchObject({ failing: true, token: 'state-crit', ratio: null })
    expect(edgeNumbers(group([known, unknown]))).toBe('! 1k')
    expect(layoutOf(calls([known, unknown]), { errorsOnly: true, unit: 'namespace' }).edges).toHaveLength(1)
  })

  it('counts a call that says no failures, its counts left out, as succeeded', () => {
    expect(group([known, call('api', 'db', { requests: 900 })])).toMatchObject({ errors: 40, ratio: 0.04 })
    expect(regroup([call('web', 'db', { requests: 5 })], 'namespace')[0]).toEqual(expect.not.objectContaining({ errors: null }))
  })
})

describe('calls placed by name at one end, the metric naming a namespace for others', () => {
  it('says the same-named services may be merged', () => {
    const edge = call('web', 'api', { requests: 1 })
    expect(mergedByName(calls([edge]))).toBe(false)
    expect(mergedByName(calls([{ ...edge, to: { ...edge.to, matched_by: 'workload_name_unscoped' } }]))).toBe(true)
    expect(mergedByName(calls([{ ...edge, from: { ...edge.from, matched_by: 'service_selector_unscoped' } }]))).toBe(true)
  })
})

describe('the words of a failing line whose failures were not all read', () => {
  const edges = [
    call('web', 'db', { requests: 100, errors: 40, error_ratio: 0.4 }),
    call('api', 'db', { requests: 900, errors: null, error_ratio: null }),
  ]

  it('say that calls failed in the drawing\'s title and label', () => {
    const answer = calls(edges)
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(GraphDrawing, { layout: layoutOf(answer, { errorsOnly: false, unit: 'namespace' }), calls: answer })))
    const said = 'shop calls data, 1000 requests, some calls failed (not all were read)'
    expect(html).toContain(`<title>${said}</title>`)
    expect(html).toContain(`aria-label="Links for ${said}"`)
  })

  it('say it on the App map\'s box too', () => {
    const t = i18n.getFixedT('en')
    expect(peerText(t, { kind: 'service', requests: 10, ratio: null, p90Ms: null, failing: true })).toBe('service, 10 requests, some calls failed (not all were read)')
    expect(peerText(t, { kind: 'service', requests: 10, ratio: null, p90Ms: null, failing: false })).toBe('service, 10 requests')
  })
})

// The route's shape: a line with no failures leaves errors and error_ratio out; unread ones are null.
describe('two lines the App map puts in one box', () => {
  const web = end('shop', 'Deployment', 'web')
  const pay = { namespace: 'a', service: 'pay' }
  const line = (over: Partial<CallEdge>): CallEdge => ({ from: web, to: pay, sources: ['traces'], requests: 50, ...over })
  const box = (edges: CallEdge[]) => sideOf(edges, web.id, 'out')

  it('keeps the failures of the one beside a line that says none', () => {
    const side = box([line({ errors: 5, error_ratio: 0.1 }), line({ sources: ['network'] })])
    expect(side.failing).toBe(1)
    expect(side.peers[0]).toMatchObject({ requests: 100, errors: 5, ratio: 0.05, failing: true })
  })

  it('says no count beside an unread line, and stays failing, whatever the order and number', () => {
    const lines = [line({ errors: 5, error_ratio: 0.1 }), line({ errors: null, error_ratio: null }), line({ errors: 1, error_ratio: 0.02 })]
    for (const edges of [lines, [...lines].reverse()]) {
      expect(box(edges).peers[0]).toMatchObject({ requests: 150, errors: null, ratio: null, failing: true })
    }
  })

  it('says no count when neither line says one', () => {
    expect(box([line({}), line({})]).peers[0]).toMatchObject({ errors: null, ratio: null, failing: false })
  })
})

describe('services of one name in two namespaces', () => {
  const web = end('shop', 'Deployment', 'web')
  const to = (namespace: string, errors?: number): CallEdge => ({ from: web, to: { namespace, service: 'pay' }, sources: ['traces'], requests: 50, ...(errors ? { errors, error_ratio: errors / 50 } : {}) })

  it('are two boxes, in the graph and on the App map', () => {
    const edges = [to('a', 5), to('b')]
    expect(layoutOf(calls(edges), { errorsOnly: false }).nodes).toHaveLength(3)
    expect(sideOf(edges, web.id, 'out').peers.map((p) => [p.namespace, p.errors]).sort()).toEqual([['a', 5], ['b', null]])
  })

  it('keeps the id of a service with no namespace', () => {
    expect(endId({ service: 'pay' })).toBe('service:pay')
    expect(endId({ namespace: 'a', service: 'pay' })).toBe('service:a/pay')
  })
})
