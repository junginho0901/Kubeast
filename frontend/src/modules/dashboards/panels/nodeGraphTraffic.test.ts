import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { CallEdge, CallsAnswer } from './consoleReads'
import { GraphDrawing } from './NodeGraphPanel'
import { layoutOf, replayAt, replaySteps, trafficAvailable, trafficPeriod, TRAFFIC_MAX_NODES, TRAFFIC_PERIOD_FAST_S, TRAFFIC_PERIOD_SLOW_S } from './nodeGraph'

// The map's traffic picture and replay (9-21): both draw the answer already read, with no read of their own.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

const end = (name: string) => ({ id: `a/Deployment/${name}`, namespace: 'a', kind: 'Deployment', name })
const edge = (from: string, to: string, requests = 100): CallEdge => ({ from: end(from), to: end(to), sources: ['traces'], requests, errors: 0, error_ratio: 0 })
const answer = (edges: CallEdge[]): CallsAnswer => ({ available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length })

describe('the traffic picture', () => {
  it('runs faster on a busier line, between 1 s and 4 s', () => {
    expect(trafficPeriod(1000, 1000)).toBe(TRAFFIC_PERIOD_FAST_S)
    expect(trafficPeriod(10, 1000)).toBeLessThan(TRAFFIC_PERIOD_SLOW_S)
    expect(trafficPeriod(10, 1000)).toBeGreaterThan(trafficPeriod(100, 1000))
    expect(trafficPeriod(0, 1000)).toBe(TRAFFIC_PERIOD_SLOW_S)
  })

  it('is off past TRAFFIC_MAX_NODES boxes and for a graph with no calls counted', () => {
    const small = layoutOf(answer([edge('x', 'y')]), { errorsOnly: false })
    expect(trafficAvailable(small)).toBe(true)
    const many = layoutOf(answer(Array.from({ length: TRAFFIC_MAX_NODES }, (_, i) => edge(`s${i}`, `t${i}`))), { errorsOnly: false })
    expect(many.nodes.length).toBe(TRAFFIC_MAX_NODES * 2)
    expect(trafficAvailable(many)).toBe(false)
    expect(trafficAvailable(layoutOf(answer([edge('x', 'y', 0)]), { errorsOnly: false }))).toBe(false)
  })

  it('draws no dash until it is asked for', () => {
    const calls = answer([edge('x', 'y')])
    const html = draw(createElement(GraphDrawing, { layout: layoutOf(calls, { errorsOnly: false }), calls }))
    expect(html).not.toContain('nodegraph-traffic-dash')
    expect(html).toContain('data-testid="nodegraph-traffic"')
    expect(html).toContain('data-testid="nodegraph-replay"')
  })

  it('says why the picture is off for a large map', () => {
    const calls = answer(Array.from({ length: TRAFFIC_MAX_NODES }, (_, i) => edge(`s${i}`, `t${i}`)))
    const html = draw(createElement(GraphDrawing, { layout: layoutOf(calls, { errorsOnly: false }), calls }))
    expect(html).toContain('nodegraph-traffic-off')
  })
})

describe('the replay', () => {
  const calls = answer([edge('a', 'b'), edge('b', 'c'), edge('a', 'c')])
  const layout = layoutOf(calls, { errorsOnly: false })

  it('has a step a layer and shows the boxes of the layers up to the step, and the lines between shown boxes', () => {
    expect(replaySteps(layout)).toBe(3)
    const first = replayAt(layout, 0)
    expect([...first.nodes].length).toBe(1)
    expect(first.edges.size).toBe(0)
    const second = replayAt(layout, 1)
    expect(second.nodes.size).toBe(2)
    expect(second.edges.size).toBe(1)
    const last = replayAt(layout, 99)
    expect(last.nodes.size).toBe(3)
    expect(last.edges.size).toBe(layout.edges.length)
  })

  it('has one step for a map of one layer', () => {
    expect(replaySteps({ nodes: [], edges: [], width: 0, height: 0, left: 0, hiddenNodes: 0, unread: 0 })).toBe(1)
  })
})
