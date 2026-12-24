import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { isLogQLMetric, panelRequests, runRequest, type PanelContext, type RequestResult } from './queries'
import { panelState } from './panelState'
import type { PanelProps, PanelResult } from './panels/common'
import StatPanel from './panels/StatPanel'
import { tableOf } from './panels/table'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'

// A LogQL metric query (count_over_time, rate, sum by …) in a panel that draws numbers: read through the query routes'
// /logsearch/logql over the panel's range at a Prometheus panel's step (a matrix), or at the range's end with instant (a
// vector), and drawn as a Prometheus answer is: the same series names from the legend, the same points, the same
// "n more". A logs panel takes log queries only, and a log query in a numeric panel is not sent. The answers come
// through the API client from a fake gateway.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

type Sent = { url: string; params: Record<string, unknown> }
function answering(answer: (url: string) => unknown): Sent[] {
  const sent: Sent[] = []
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
    return { data: answer(String(config.url)), status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 6 * 3_600_000
const ctx: PanelContext = { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 720, scope: { variables: [{ name: 'ns', kind: 'query', value: ['web'], text: ['web'], options: ['web', 'db'] }], fromMs: FROM, toMs: TO }, utcOffsetSec: 0, dashboard: 'd-7f3a' }
const asDrawn = (r: RequestResult): PanelResult => ({ frames: r.frames, moreSeries: r.moreSeries, logs: [], logsTruncated: false })
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, result: PanelResult) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'Errors', result, fromMs: FROM, toMs: TO })))

const METRIC = 'sum by (pod) (count_over_time({namespace="$ns"} |= "error" [$__auto]))'

describe('which LogQL is a metric query', () => {
  it('reads a selector first as a log query and anything else as a metric query', () => {
    for (const q of ['{app="web"}', '  {app="web"} |= "x"', '# lines\n{app="web"} | json', '']) expect(isLogQLMetric(q), q).toBe(false)
    for (const q of ['rate({app="web"}[1m])', 'sum by (pod) (count_over_time({a="b"}[5m]))', '# errors\ncount_over_time({a="b"}[5m])', '(rate({a="b"}[1m]))', '1 + sum(rate({a="b"}[1m]))']) expect(isLogQLMetric(q), q).toBe(true)
  })
})

describe('a LogQL metric query in a panel of numbers', () => {
  it("is read over the range at the step and aligned range a Prometheus panel of that width reads, with Loki's $__auto the step", () => {
    const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'loki', expr: METRIC, legend: '{{pod}}' }, { refId: 'B', expr: 'up' }] }
    const [loki, prom] = panelRequests(panel, ctx)
    expect(loki).toEqual({
      kind: 'logMetric', refId: 'A', cluster: 'kind-a', legend: '{{pod}}', instant: false, dashboard: 'd-7f3a',
      expr: 'sum by (pod) (count_over_time({namespace="web"} |= "error" [30s]))',
      start: FROM / 1000, end: TO / 1000, step: 30,
    })
    expect(prom.kind === 'prometheus' && [prom.start, prom.end, prom.step]).toEqual([loki.kind === 'logMetric' && loki.start, loki.kind === 'logMetric' && loki.end, 30])
  })

  it('draws its series as a Prometheus answer of the same series is drawn', async () => {
    const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'loki', expr: METRIC, legend: '{{pod}} errors' }] }
    const series = [{ metric: { pod: 'web-1' }, points: [{ t: FROM / 1000, v: 1 }, { t: FROM / 1000 + 30, v: 4 }] }, { metric: { pod: 'web-2' }, points: [{ t: FROM / 1000, v: 2 }] }]
    const sent = answering(() => ({ resultType: 'matrix', series, seriesTotal: 2, stepSeconds: 30 }))
    const loki = await runRequest(panelRequests(panel, ctx)[0])
    expect(sent).toEqual([{ url: '/obs/logsearch/logql', params: { q: 'sum by (pod) (count_over_time({namespace="web"} |= "error" [30s]))', start: new Date(FROM).toISOString(), end: new Date(TO).toISOString(), step: 30, dashboard: 'd-7f3a', cluster: 'kind-a' } }])
    answering(() => ({ available: true, results: series }))
    const prom = await runRequest(panelRequests({ ...panel, queries: [{ refId: 'A', expr: 'x', legend: '{{pod}} errors' }] }, ctx)[0])
    // the same frames; each read's own cost (time, points asked) is its own
    expect({ ...loki, cost: undefined }).toEqual({ ...prom, cost: undefined })
    expect(loki.frames.map((f) => [f.name, f.values])).toEqual([['web-1 errors', [1, 4]], ['web-2 errors', [2]]])
    expect(panelState({ result: asDrawn(loki), loading: false, refreshing: false, unavailable: false })).toBe('shown')
  })

  it('is read at the end of the range when instant, and a stat and a table draw its value', async () => {
    for (const kind of ['stat', 'table']) {
      const panel: Panel = { kind, queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({app="web"}[$__range]))', instant: true }] }
      const sent = answering(() => ({ resultType: 'vector', series: [{ metric: {}, points: [{ t: TO / 1000, v: 1234 }] }], seriesTotal: 1 }))
      const read = await runRequest(panelRequests(panel, ctx)[0])
      expect(sent[0].params).toMatchObject({ q: 'sum(count_over_time({app="web"}[21600s]))', instant: 'true', end: new Date(TO).toISOString() })
      expect(sent[0].params.step).toBeUndefined()
      expect(read.frames).toEqual([{ refId: 'A', name: '{}', labels: {}, times: [TO / 1000], values: [1234] }])
      if (kind === 'stat') expect(draw(StatPanel, panel, asDrawn(read))).toContain('title="1234">1234</span>')
      else expect(tableOf(panel, read.frames).rows.map((r) => r.numbers['value:A'])).toEqual([1234])
    }
  })

  it('counts the series the log store left out, and refuses an answer of log lines', async () => {
    const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'loki', expr: 'rate({a="b"}[1m])' }] }
    answering(() => ({ resultType: 'matrix', series: [{ metric: { a: '1' }, points: [] }], seriesTotal: 140, truncated: true }))
    expect((await runRequest(panelRequests(panel, ctx)[0])).moreSeries).toBe(139)
    answering(() => ({ resultType: 'streams', lines: [{ line: 'x' }] }))
    await expect(runRequest(panelRequests(panel, ctx)[0])).rejects.toThrow(/logs panel/)
  })

  it('sends no log query from a panel of numbers and no metric query from a logs panel, and says why', () => {
    const numbers = panelRequests({ kind: 'gauge', queries: [{ refId: 'A', store: 'loki', expr: '{app="web"} |= "x"' }] }, ctx)
    expect(numbers).toEqual([{ kind: 'skipped', refId: 'A', reason: 'logQuery', store: 'loki' }])
    const logs = panelRequests({ kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: 'rate({app="web"}[1m])' }, { refId: 'B', store: 'loki', expr: '{app="web"}' }] }, ctx)
    expect(logs.map((r) => [r.kind, r.kind === 'skipped' ? r.reason : r.refId])).toEqual([['skipped', 'logqlMetric'], ['logs', 'B']])
    expect(i18n.t('dashboards.panel.skippedLogQuery', { refId: 'A' })).toContain('logs panel only')
  })
})
