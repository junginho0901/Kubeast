import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Frame } from '../queries'
import type { Panel } from '../model'
import type { CallEdge, CallsAnswer } from './consoleReads'
import { edgeFailure, edgeLook, layoutOf } from './nodeGraph'
import { nodeGraphOptions } from './listKinds'
import SloPanel from './SloPanel'
import { ERROR_FROM, ERROR_TO, byCode, errorsOf, expectedFor, isErrorCode, parseExpected, sloOf, sloOptions } from './slo'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (refId: string, values: number[], labels: Record<string, string> = {}): Frame => ({ refId, name: refId, labels, times: values.map((_, i) => 60 * i), values })
const end = (name: string) => ({ id: `shop/Deployment/${name}`, namespace: 'shop', kind: 'Deployment', name })

describe('what counts as an error', () => {
  it('is 500 to 599 by default, 4xx counting as succeeded, unless the target is expected to answer with the code or its class', () => {
    expect(isErrorCode('200')).toBe(false)
    expect(isErrorCode('302')).toBe(false)
    expect(isErrorCode('404')).toBe(false)
    expect(isErrorCode('429')).toBe(false)
    expect(isErrorCode('499')).toBe(false)
    expect(isErrorCode('500')).toBe(true)
    expect(isErrorCode('503')).toBe(true)
    expect(isErrorCode('599')).toBe(true)
    expect([ERROR_FROM, ERROR_TO]).toEqual([500, 599])
    expect(isErrorCode('503', ['503'])).toBe(false)
    expect(isErrorCode('502', ['5xx'])).toBe(false)
    expect(isErrorCode('500', ['503'])).toBe(true)
    expect(isErrorCode('OK')).toBe(false)
    expect(isErrorCode('unavailable')).toBe(true)
  })

  it('reads the expected codes of a target and of every target, and drops what is not a code', () => {
    const e = parseExpected({ api: ['404', 410, 'nonsense', '5XX'], '*': ['429'], empty: [], bad: 'x' })
    expect(e).toEqual({ api: ['404', '410', '5xx'], '*': ['429'] })
    expect(expectedFor(e, 'api')).toEqual(['429', '404', '410', '5xx'])
    expect(expectedFor(e, 'web')).toEqual(['429'])
    expect(parseExpected([1, 2])).toEqual({})
  })

  it('sums the calls whose code is an error', () => {
    expect(errorsOf({ '200': 90, '404': 7, '500': 3 })).toBe(3)
    expect(errorsOf({ '200': 90, '503': 7, '500': 3 }, ['503'])).toBe(3)
  })
})

describe('the objective and the error budget', () => {
  const panel = (options: Record<string, unknown>) => ({ kind: 'slo', options } as unknown as Panel)

  it('works the budget out from the two queries, by the codes the service is expected to answer with', () => {
    const frames = [frame('A', [1000, 1000]), frame('B', [1, 1], { code: '500' }), frame('B', [8, 8], { code: '503' })]
    const plain = sloOf(frames, sloOptions(panel({ objective: 99 })))
    expect(plain.errors).toBe(18)
    expect(plain.state).toBe('warn')
    const tolerant = sloOf(frames, sloOptions(panel({ objective: 99, service: 'api', expected: { api: ['503'] } })))
    expect(tolerant.errors).toBe(2)
    expect(tolerant.availability).toBeCloseTo(99.9, 5)
    expect(tolerant.remaining).toBeCloseTo(0.9, 5)
    expect(tolerant.burn).toBeCloseTo(0.1, 5)
    expect(tolerant.state).toBe('ok')
    expect(tolerant.points).toHaveLength(2)
    // the budget of another service is not touched
    expect(sloOf(frames, sloOptions(panel({ objective: 99, service: 'web', expected: { api: ['503'] } }))).errors).toBe(18)
  })

  it('warns under a quarter of the budget and has no data without calls', () => {
    const frames = [frame('A', [1000]), frame('B', [8], { code: '500' })]
    expect(sloOf(frames, sloOptions(panel({ objective: 99 }))).state).toBe('warn')
    expect(sloOf([frame('B', [5])], sloOptions(panel({}))).state).toBe('no_data')
    // the failed-calls query missing or empty is not "all well": the calls alone judge nothing
    expect(sloOf([frame('A', [1000])], sloOptions(panel({}))).state).toBe('no_data')
    expect(sloOf([frame('A', [1000]), frame('B', [])], sloOptions(panel({}))).state).toBe('ok')
  })

  it('treats a series with no code as all failed, since the query chose it', () => {
    expect(byCode([frame('B', [2, 3])])).toEqual({ '500': 5 })
  })

  it('draws the figure, the bar and the words, and says so when nothing was read', () => {
    const draw = (p: Panel, frames: Frame[]) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(SloPanel, { panel: p, title: 't', fromMs: 0, toMs: 1, result: { frames, moreSeries: 0, logs: [], logsTruncated: false } })))
    const html = draw(panel({ objective: 99 }), [frame('A', [1000]), frame('B', [20], { code: '500' })])
    expect(html).toContain('slo-panel')
    expect(html).toContain('data-state="crit"')
    expect(html).toContain('budget overspent')
    expect(draw(panel({}), [])).toContain('slo-none')
    expect(draw(panel({}), [frame('A', [1000])])).toContain('slo-none')
  })
})

describe('the service map and the SLO count failed calls by one rule', () => {
  const edge = (codes: Record<string, number> | undefined, extra: Partial<CallEdge> = {}): CallEdge => ({ from: end('web'), to: end('api'), sources: ['traces'], requests: 100, errors: 10, error_ratio: 0.1, ...(codes ? { codes } : {}), ...extra })

  it('gives the same failed calls for the same codes, expected or not', () => {
    const codes = { '200': 80, '404': 5, '503': 12, '500': 8 }
    for (const rule of [[], ['503'], ['5xx'], ['500']]) {
      expect(edgeFailure(edge(codes), rule).errors).toBe(errorsOf(codes, rule))
      const viaSlo = sloOf([frame('A', [100]), ...Object.entries(codes).map(([code, n]) => frame('B', [n], { code }))], { objective: 99, service: 'api', expected: { api: rule } })
      expect(viaSlo.errors).toBe(errorsOf(codes, rule))
    }
  })

  it('does not colour a line red for a code the callee is expected to answer with', () => {
    const e = edge({ '200': 88, '503': 12 })
    expect(edgeLook(e).token).toBe('state-crit')
    // 4xx answers are not failures by default
    expect(edgeLook(edge({ '200': 80, '404': 20 })).failing).toBe(false)
    expect(edgeLook(e, { expected: { api: ['503'] } })).toMatchObject({ token: 'neutral', failing: false })
    expect(edgeLook(e, { expected: { web: ['503'] } }).token).toBe('state-crit')
  })

  it('leaves a box well when only expected calls failed into it, and keeps the server state otherwise', () => {
    const answer = (codes: Record<string, number> | undefined): CallsAnswer => ({ available: true, sources: [], paths: [], suspects: [{ id: 'shop/Deployment/api', health: 'error', signals: ['calls_fail'] }], edges: [edge(codes)], edges_total: 1 })
    const opts = (expected: Record<string, string[]>) => nodeGraphOptions({ kind: 'nodeGraph', options: { namespace: 'shop', expected } } as unknown as Panel)
    const health = (calls: CallsAnswer, expected: Record<string, string[]>) => layoutOf(calls, opts(expected)).nodes.find((n) => n.label === 'api')?.health
    expect(health(answer({ '200': 88, '503': 12 }), { api: ['503'] })).toBe('ok')
    expect(health(answer({ '200': 88, '503': 12 }), {})).toBe('error')
    expect(health(answer({ '200': 88, '500': 12 }), { api: ['503'] })).toBe('error')
    // calls with no codes keep the server's numbers and state
    expect(health(answer(undefined), { api: ['503'] })).toBe('error')
  })

  it('is the server numbers without expected codes or codes (the map as it was)', () => {
    expect(edgeFailure(edge(undefined))).toEqual({ errors: 10, ratio: 0.1 })
    expect(nodeGraphOptions({ kind: 'nodeGraph', options: {} } as unknown as Panel).expected).toEqual({})
  })
})
