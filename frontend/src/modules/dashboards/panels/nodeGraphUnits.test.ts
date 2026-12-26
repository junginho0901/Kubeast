import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { CallEdge, CallsAnswer } from './consoleReads'
import { GraphDrawing } from './NodeGraphPanel'
import { busiest, edgeLook, layoutOf, regroup, zoomStep, ZOOM_MAX, ZOOM_MIN } from './nodeGraph'

// The service map's second pass: the colour of a line by failed calls or by p90 with the limit the panel sets, one box a
// service or a namespace with the failure rate weighted by requests, the busiest boxes, and the zoom.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const end = (ns: string, kind: string, name: string) => ({ id: `${ns}/${kind}/${name}`, namespace: ns, kind, name })
const edge = (from: ReturnType<typeof end>, to: ReturnType<typeof end>, extra: Partial<CallEdge> = {}): CallEdge => ({ from, to, sources: ['traces'], requests: 100, errors: 0, error_ratio: 0, ...extra })
const answer = (edges: CallEdge[]): CallsAnswer => ({ available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length })

describe('the colour of a line', () => {
  it('is critical from the limit the panel sets, not a fixed 5%', () => {
    const e = edge(end('a', 'Deployment', 'x'), end('a', 'Deployment', 'y'), { requests: 100, errors: 3, error_ratio: 0.03 })
    expect(edgeLook(e).token).toBe('state-warn')
    expect(edgeLook(e, { failCritPercent: 2 }).token).toBe('state-crit')
    expect(edgeLook(e, { failCritPercent: 3 }).token).toBe('state-crit')
    expect(edgeLook(e, { failCritPercent: 10 }).token).toBe('state-warn')
  })

  it('is critical at exactly a decimal limit', () => {
    const at = (percent: number) => edge(end('a', 'Deployment', 'x'), end('a', 'Deployment', 'y'), { requests: 1000, errors: Math.round(percent * 10), error_ratio: Math.round(percent * 10) / 1000 })
    for (const p of [0.9, 1.1, 2.3, 4.7]) expect(edgeLook(at(p), { failCritPercent: p }).token).toBe('state-crit')
    expect(edgeLook(at(1.0), { failCritPercent: 1.1 }).token).toBe('state-warn')
  })

  it('follows the p90 when coloured by latency, warning from half the limit, and keeps the dash for failed calls', () => {
    const slow = edge(end('a', 'Deployment', 'x'), end('a', 'Deployment', 'y'), { p90_ms: 1200 })
    const mid = { ...slow, p90_ms: 600 }
    const fast = { ...slow, p90_ms: 20, errors: 2, error_ratio: 0.02 }
    expect(edgeLook(slow, { colourBy: 'latency' }).token).toBe('state-crit')
    expect(edgeLook(mid, { colourBy: 'latency' }).token).toBe('state-warn')
    expect(edgeLook(mid, { colourBy: 'latency', latencyCritMs: 2000 }).token).toBe('neutral')
    expect(edgeLook(fast, { colourBy: 'latency' })).toMatchObject({ token: 'neutral', failing: true })
    // by failed calls the p90 does not colour
    expect(edgeLook(slow).token).toBe('neutral')
  })
})

describe('boxes as services or namespaces', () => {
  const web = end('shop', 'Deployment', 'web')
  const api = end('shop', 'Deployment', 'api')
  const apiSts = end('shop', 'StatefulSet', 'api')
  const pay = end('pay', 'Deployment', 'pay')

  it('joins workloads of one name into a service and adds the calls of one line', () => {
    const edges = [
      edge(web, api, { requests: 900, errors: 0, error_ratio: 0, p90_ms: 40 }),
      edge(web, apiSts, { requests: 100, errors: 50, error_ratio: 0.5, p90_ms: 300 }),
    ]
    const [one, ...rest] = regroup(edges, 'service')
    expect(rest).toEqual([])
    expect(one.requests).toBe(1000)
    expect(one.errors).toBe(50)
    // 50 of 1000 failed (5%), not the 25% mean of 0% and 50%
    expect(one.error_ratio).toBeCloseTo(0.05)
    // the p90 is the highest, never averaged
    expect(one.p90_ms).toBe(300)
    expect(edgeLook(one).token).toBe('state-crit')
  })

  it('draws one box a namespace and leaves a call inside one out', () => {
    const edges = [edge(web, api), edge(api, pay, { requests: 10, errors: 1, error_ratio: 0.1 }), edge(web, pay, { requests: 30, errors: null, error_ratio: null })]
    const g = layoutOf(answer(edges), { errorsOnly: false, unit: 'namespace' })
    expect(g.nodes.map((n) => n.id).sort()).toEqual(['ns:pay', 'ns:shop'])
    expect(g.edges).toHaveLength(1)
    // one of the two calls' failures were not read, so the line's are not known; the one read keeps it failing
    expect(g.edges[0]).toMatchObject({ from: 'ns:shop', to: 'ns:pay', requests: 40, errors: null, ratio: null, failing: true })
  })

  it('keeps an unknown failure count unknown, and the workload unit as the route gave it', () => {
    const e = edge(web, pay, { requests: 30, errors: null, error_ratio: null })
    expect(regroup([e], 'service')[0]).toMatchObject({ errors: null, error_ratio: null, requests: 30 })
    const same = [edge(web, api)]
    expect(regroup(same, 'workload')).toBe(same)
  })

  it('leaves what is outside the pods as it is', () => {
    const out = { id: 'outside:rds', outside: 'rds' }
    const [r] = regroup([edge(web, out as unknown as ReturnType<typeof end>)], 'namespace')
    expect(r.from.id).toBe('ns:shop')
    expect(r.to.id).toBe('outside:rds')
  })
})

describe('the busiest boxes', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  const edges = ids.slice(1).map((n, i) => edge(end('n', 'Deployment', ids[i]), end('n', 'Deployment', n), { requests: (i + 1) * 100 }))

  it('keeps the edges between the busiest `max` ends and says how many it left out', () => {
    const { kept, left } = busiest(edges, 3)
    expect(left).toBeGreaterThan(0)
    expect(kept.length + left).toBe(edges.length)
    const nodes = new Set(kept.flatMap((e) => [e.from.id, e.to.id]))
    expect(nodes.size).toBeLessThanOrEqual(3)
    expect(nodes.has('n/Deployment/e')).toBe(true)
  })

  it('keeps all when they fit', () => {
    expect(busiest(edges, 5)).toEqual({ kept: edges, left: 0 })
  })

  it('shows in the layout how many were left', () => {
    const g = layoutOf(answer(edges), { errorsOnly: false, maxNodes: 3 })
    expect(g.nodes.length).toBeLessThanOrEqual(3)
    expect(g.left).toBeGreaterThan(0)
  })
})

describe('zoom', () => {
  it('steps by one and a half times between the whole picture and four times', () => {
    expect(zoomStep(1, 'in')).toBe(1.5)
    expect(zoomStep(1, 'out')).toBe(ZOOM_MIN)
    expect(zoomStep(3, 'in')).toBe(ZOOM_MAX)
    expect(zoomStep(ZOOM_MAX, 'in')).toBe(ZOOM_MAX)
  })

  it('starts at the whole picture with zoom out and fit off', () => {
    const calls = answer([edge(end('a', 'Deployment', 'x'), end('a', 'Deployment', 'y'))])
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(GraphDrawing, { layout: layoutOf(calls, { errorsOnly: false }), calls })))
    expect(html).toMatch(/data-testid="nodegraph-zoom-out"[^>]*disabled|disabled=""[^>]*data-testid="nodegraph-zoom-out"/)
    expect(html).toMatch(/disabled=""[^>]*data-testid="nodegraph-zoom-fit"|data-testid="nodegraph-zoom-fit"[^>]*disabled/)
    expect(html).toContain('data-scale="1"')
    expect(html).not.toMatch(/disabled=""[^>]*data-testid="nodegraph-zoom-in"/)
  })
})
