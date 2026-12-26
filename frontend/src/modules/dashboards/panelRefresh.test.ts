import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { panelRequests, runRequest, type PanelContext, type RequestResult } from './queries'
import { panelReadOf, type Kept, type PanelRead, type ReadSnapshot } from './usePanelResult'
import { panelShown, panelState, staleDrawing } from './panelState'
import { dashboardLayer } from './dashboardLayer'
import { StaleNote } from './PanelFrame'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'

// A dashboard panel whose refresh fails after an answer was drawn, as Monitoring's tabs do with their rows: it keeps
// the drawing, says on the panel that the refresh failed, why and how old the drawing is, and tells the floating chat
// that the refresh failed, why, when the drawing was read and how old it was (refresh_failed), and no count, value or
// line of the drawing (#895); a read past the limit keeps its own state and wait and says the drawing is old too, and
// the next whole read clears it. The reads go through the API client to a fake gateway, and the panel's read is worked
// out from its queries as usePanelResult does (panelReadOf).

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const ctx: PanelContext = { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: [], fromMs: FROM, toMs: TO }, utcOffsetSec: 0, dashboard: 'd-7f3a' }
const cpu: Panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))' }] }

function answering(answer: () => unknown) {
  client.defaults.adapter = async (config) => ({ data: answer(), status: 200, statusText: 'OK', headers: {}, config })
}
function refusing(status: number, detail: string, headers: Record<string, string> = {}) {
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, null, { status, statusText: '', data: { detail }, headers, config })
  }
}

// one read of the panel's query through the fake gateway
const series = (...pods: string[]) => ({ available: true, results: pods.map((pod, i) => ({ metric: { pod }, points: [{ t: TO / 1000, v: i + 1 }] })) })
async function readOnce(): Promise<RequestResult> {
  return runRequest(panelRequests(cpu, ctx)[0])
}
async function failOnce(): Promise<unknown> {
  return runRequest(panelRequests(cpu, ctx)[0]).then(() => { throw new Error('the read did not fail') }, (e: unknown) => e)
}

// a metrics read a 429 named a wait for is waited out and asked once more (queries.ts limiter): the clock is run through
// the wait, from a minute back so the line holds nothing back afterwards
async function waitedOut<T>(read: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ now: Date.now() - 60_000 })
  const done = read()
  await vi.advanceTimersByTimeAsync(7_000)
  vi.useRealTimers()
  return done
}

// the query as useQueries gives it
const answered = (data: RequestResult, at: number): ReadSnapshot => ({ skipped: false, pending: false, failed: false, data, dataUpdatedAt: at, errorUpdatedAt: 0 })
const onItsWay = (): ReadSnapshot => ({ skipped: false, pending: true, failed: false, dataUpdatedAt: 0, errorUpdatedAt: 0 })
const failedAt = (error: unknown, at: number): ReadSnapshot => ({ skipped: false, pending: false, failed: true, error, dataUpdatedAt: 0, errorUpdatedAt: at })

// a panel: what it kept between renders, as the hook's ref holds it
function aPanel() {
  let kept: Kept | null = null
  return (reads: ReadSnapshot[], view?: string): PanelRead => {
    const out = panelReadOf(kept, reads, view)
    kept = out.kept
    return out.read
  }
}

// the line over the drawing, its age read on a page clock at `at`
const note = (read: PanelRead, at: number) => {
  const stale = staleDrawing(read)
  if (!stale) return ''
  vi.useFakeTimers({ now: at, toFake: ['Date'] })
  try {
    return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(StaleNote, { read, readAt: stale.readAt })))
  } finally {
    vi.useRealTimers()
  }
}

const T0 = TO + 5_000

describe('a dashboard panel whose refresh fails after an answer was drawn', () => {
  it('keeps the drawing, says the refresh failed with why and how old the drawing is, and tells the chat the same', async () => {
    const panel = aPanel()
    answering(() => series('web-1', 'web-2'))
    const first = await readOnce()
    let read = panel([answered(first, T0)])
    expect([panelState(read), read.readAt, staleDrawing(read)]).toEqual(['shown', T0, null])

    // the next refresh on its way: the drawing stays, no word of a failure
    read = panel([onItsWay()])
    expect([panelState(read), read.refreshing, read.error]).toEqual(['shown', true, undefined])

    refusing(502, 'the store did not answer')
    const error = await failOnce()
    read = panel([failedAt(error, T0 + 30_000)])
    expect(panelState(read)).toBe('refresh_failed')
    expect(staleDrawing(read)?.result.frames.map((f) => f.labels.pod)).toEqual(['web-1', 'web-2'])
    const html = note(read, T0 + 45_000)
    expect(html).toContain('data-testid="panel-stale" data-state="refresh_failed"')
    expect(html).toContain(`data-read-at="${new Date(T0).toISOString()}"`)
    expect(html).toContain('Refresh failed; the values shown were read 45s ago: the store did not answer')
    const told = panelShown(read, 'CPU', 'timeseries')
    expect(told).toEqual({
      title: 'CPU', kind: 'timeseries', state: 'refresh_failed', reason: 'the store did not answer',
      refresh_failed: { values_from: new Date(T0).toISOString(), failed_at: new Date(T0 + 30_000).toISOString(), age_s: 30 },
    })

    // the refresh after it on its way: the drawing is still the old one and says so
    read = panel([onItsWay()])
    expect([panelState(read), read.refreshing, staleDrawing(read)?.failedAt]).toEqual(['refresh_failed', true, T0 + 30_000])

    const layer = dashboardLayer({ id: 'd-7f3a', title: 'Web', cluster: 'kind-a', from: 'now-1h', to: 'now', panels: 2, state: 'shown' }, {
      cpu: told,
      mem: { title: 'Memory', kind: 'stat', state: 'shown', series: 1 },
    })
    expect(layer.summary).toBe('Dashboard Web on kind-a · 2 of 2 panels on the page: 1 refresh failed, 1 shown; 1 drawing what was read before a failed refresh')
    expect(layer.data).toMatchObject({ panels_drawing_older: 1, panel_states: { refresh_failed: 1, shown: 1 } })
    expect((layer.data?.panels as { refresh_failed?: unknown }[])[1]).not.toHaveProperty('refresh_failed')
  })

  it('keeps the limited state and the wait of a 429 after a success, and says the drawing is old too', async () => {
    const panel = aPanel()
    answering(() => series('web-1'))
    panel([answered(await readOnce(), T0)])
    const detail = 'too many dashboard queries: 240 a minute for each person on this server; the next in 7 s'
    refusing(429, detail, { 'retry-after': '7' })
    const read = panel([failedAt(await waitedOut(failOnce), T0 + 10_000)])
    expect(panelState(read)).toBe('limited')
    const html = note(read, T0 + 12_000)
    expect(html).toContain('data-state="limited"')
    expect(html).toContain('data-retry-after="7"')
    expect(html).toContain(`Read limit reached; the next read can go in 7 s, and the values shown were read 12s ago: ${detail}`)
    expect(panelShown(read, 'CPU', 'timeseries')).toEqual({
      title: 'CPU', kind: 'timeseries', state: 'limited', reason: detail, retry_after_s: 7,
      refresh_failed: { values_from: new Date(T0).toISOString(), failed_at: new Date(T0 + 10_000).toISOString(), age_s: 10 },
    })
    // the log search's own minute names no wait
    refusing(429, 'too many log searches: 20 per minute')
    const noWait = panel([failedAt(await failOnce(), T0 + 20_000)])
    expect(note(noWait, T0 + 20_000)).toContain('Read limit reached; the values shown were read 20s ago: too many log searches: 20 per minute')
  })

  it('clears the note and the chat word once a read is whole again', async () => {
    const panel = aPanel()
    answering(() => series('web-1'))
    panel([answered(await readOnce(), T0)])
    refusing(502, 'the store did not answer')
    expect(panelState(panel([failedAt(await failOnce(), T0 + 30_000)]))).toBe('refresh_failed')
    answering(() => series('web-1', 'web-3'))
    const read = panel([answered(await readOnce(), T0 + 60_000)])
    expect([panelState(read), read.error, read.failedAt, read.readAt]).toEqual(['shown', undefined, undefined, T0 + 60_000])
    expect(note(read, T0 + 61_000)).toBe('')
    const told = panelShown(read, 'CPU', 'timeseries')
    expect(told).toEqual({ title: 'CPU', kind: 'timeseries', state: 'shown', series: 2 })
  })

  it('tells the chat no count, value, line or name of a drawing it keeps, of a logs panel or of series past the cut, and neither does the dashboard', async () => {
    const errors: Panel = { kind: 'logs', title: 'Errors', queries: [{ refId: 'A', store: 'loki', expr: '{app="web"} |= "timeout"' }] }
    const readLogs = () => runRequest(panelRequests(errors, ctx)[0])
    const logPanel = aPanel()
    answering(() => ({ lines: [{ ts: '2026-12-04T00:59:00Z', namespace: 'web', pod: 'web-1', container: 'app', line: 'upstream timeout after 30000 ms' }], truncated: false, bytes: 64 }))
    logPanel([answered(await readLogs(), T0)])
    refusing(502, 'the log store did not answer')
    const logError = await readLogs().then(() => { throw new Error('the read did not fail') }, (e: unknown) => e)
    const logRead = logPanel([failedAt(logError, T0 + 20_000)])
    // the panel keeps drawing its lines
    expect([panelState(logRead), logRead.result?.logs.length]).toEqual(['refresh_failed', 1])
    const logsTold = panelShown(logRead, 'Errors', 'logs')
    expect(logsTold).toEqual({
      title: 'Errors', kind: 'logs', state: 'refresh_failed', reason: 'the log store did not answer',
      refresh_failed: { values_from: new Date(T0).toISOString(), failed_at: new Date(T0 + 20_000).toISOString(), age_s: 20 },
    })

    const cpuPanel = aPanel()
    answering(() => ({ ...series('web-1', 'web-2', 'web-3'), more: 12 }))
    cpuPanel([answered(await readOnce(), T0)])
    refusing(504, 'the store timed out')
    const cpuRead = cpuPanel([failedAt(await failOnce(), T0 + 40_000)])
    expect([panelState(cpuRead), cpuRead.result?.frames.length, cpuRead.result?.moreSeries]).toEqual(['refresh_failed', 3, 12])
    const cpuTold = panelShown(cpuRead, 'CPU', 'timeseries')
    for (const told of [logsTold, cpuTold]) {
      for (const key of ['series', 'more_series', 'log_lines', 'out_of_scope']) expect(told).not.toHaveProperty(key)
    }

    const layer = dashboardLayer({ id: 'd-7f3a', title: 'Web', cluster: 'kind-a', from: 'now-1h', to: 'now', panels: 2, state: 'shown' }, { errors: logsTold, cpu: cpuTold })
    expect(layer.summary).toBe('Dashboard Web on kind-a · 2 of 2 panels on the page: 2 refresh failed; 2 drawing what was read before a failed refresh')
    expect(JSON.stringify(layer)).not.toMatch(/web-\d|upstream timeout|30000|"series"|"more_series"|"log_lines"/)
  })

  it('keeps nothing of a refusal: no drawing and no result to export after a 502 behind it, and a read that works draws again', async () => {
    const panel = aPanel()
    answering(() => series('web-1'))
    panel([answered(await readOnce(), T0)])
    refusing(403, 'You do not hold resource.prometheus.read')
    const refused = panel([failedAt(await failOnce(), T0 + 5_000)])
    // while it is refused the panel has no result: the CSV of its menu has nothing of the access that was
    expect([panelState(refused), refused.result]).toEqual(['refused', null])
    refusing(502, 'the store did not answer')
    const after = panel([failedAt(await failOnce(), T0 + 10_000)])
    expect([panelState(after), after.result, staleDrawing(after)]).toEqual(['failed', null, null])
    answering(() => series('web-2'))
    const back = panel([answered(await readOnce(), T0 + 15_000)])
    expect([panelState(back), back.result?.frames.length]).toEqual(['shown', 1])
  })

  it('draws no older answer in place of a refusal, of a first read that failed, or of an answer that drew nothing', async () => {
    let panel = aPanel()
    answering(() => series('web-1'))
    panel([answered(await readOnce(), T0)])
    refusing(403, 'You do not hold resource.prometheus.read')
    let read = panel([failedAt(await failOnce(), T0 + 5_000)])
    expect([panelState(read), staleDrawing(read)]).toEqual(['refused', null])
    expect(panelShown(read, 'CPU', 'timeseries')).toEqual({ title: 'CPU', kind: 'timeseries', state: 'refused', reason: 'You do not hold resource.prometheus.read' })

    panel = aPanel()
    refusing(502, 'the store did not answer')
    read = panel([failedAt(await failOnce(), T0)])
    expect([panelState(read), read.result, staleDrawing(read)]).toEqual(['failed', null, null])

    panel = aPanel()
    answering(() => ({ available: true, results: [] }))
    panel([answered(await readOnce(), T0)])
    refusing(502, 'the store did not answer')
    read = panel([failedAt(await failOnce(), T0 + 5_000)])
    expect([panelState(read), staleDrawing(read)]).toEqual(['failed', null])
    expect(panelShown(read, 'CPU', 'timeseries')).not.toHaveProperty('refresh_failed')
  })

  it('is read for the oldest of a panel\'s queries, and a panel waiting for its width or off the screen is reading', async () => {
    const panel = aPanel()
    answering(() => series('web-1'))
    const a = await readOnce()
    let read = panel([answered(a, T0 + 2_000), answered(a, T0), { skipped: true, pending: false, failed: false, dataUpdatedAt: 0, errorUpdatedAt: 0 }])
    expect(read.readAt).toBe(T0)
    // no request asked yet (no width): nothing is kept, so the first read says it is reading, not "No data"
    const fresh = aPanel()
    fresh([])
    read = fresh([onItsWay()])
    expect([panelState(read), read.loading]).toEqual(['loading', true])
  })

  it('a panel of two queries, one refused and one failed, says refused and holds nothing in either order', async () => {
    const forbidden = await (async () => { refusing(403, 'You do not hold resource.prometheus.read'); return failOnce() })()
    const bad = await (async () => { refusing(502, 'the store did not answer'); return failOnce() })()
    answering(() => series('web-1'))
    const first = await readOnce()
    for (const order of [[bad, forbidden], [forbidden, bad]]) {
      const panel = aPanel()
      panel([answered(first, T0), answered(first, T0)])
      const read = panel([failedAt(order[0], T0 + 5_000), failedAt(order[1], T0 + 5_000)])
      expect([panelState(read), read.result, staleDrawing(read)]).toEqual(['refused', null, null])
    }
  })
})
