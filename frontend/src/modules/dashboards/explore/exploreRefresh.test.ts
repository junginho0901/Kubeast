import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { client } from '@/services/api/client'
import { panelRequests, runRequest, type RequestResult } from '../queries'
import { panelReadOf, type Kept, type PanelRead, type ReadSnapshot } from '../usePanelResult'
import { panelOf, viewOf } from './explorePanel'
import { exploreLayer, stateOf, type ExploreShown } from './exploreLayer'

// Explore's run again of the same query whose read fails after an answer was drawn: the panel keeps the answer and the
// floating chat is told the run failed (refresh_failed), with why, when the answer drawn was read and how old it was,
// and no series, value or line of it (#895) — a read past the limit keeps its own state and wait; the next whole read
// clears it; a run of another query or range keeps nothing of the one before. The reads go through the API client to a
// fake gateway, the page's read worked out as usePanelResult does.

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

function answering(answer: () => unknown) {
  client.defaults.adapter = async (config) => ({ data: answer(), status: 200, statusText: 'OK', headers: {}, config })
}
function refusing(status: number, detail: string, headers: Record<string, string> = {}) {
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, null, { status, statusText: '', data: { detail }, headers, config })
  }
}

const TO = Date.UTC(2026, 11, 4, 1, 0, 0)
const T0 = TO + 3_000
const ran = { store: 'prometheus' as const, cluster: 'kind-a', expr: 'sum by (pod) (rate(http_requests_total[5m]))', kind: 'timeseries', from: 'now-1h', to: 'now', fromMs: TO - 3_600_000, toMs: TO }

async function run(expr = ran.expr): Promise<RequestResult> {
  const panel = panelOf({ store: 'prometheus', expr, kind: 'timeseries' }, 'Result', 1000)
  return runRequest(panelRequests(panel, { cluster: 'kind-a', fromMs: ran.fromMs, toMs: ran.toMs, widthPx: 1000, scope: { variables: [], fromMs: ran.fromMs, toMs: ran.toMs }, utcOffsetSec: 0 })[0])
}
const fail = (expr = ran.expr): Promise<unknown> => run(expr).then(() => { throw new Error('the read did not fail') }, (e: unknown) => e)
// a metrics read a 429 named a wait for is waited out and asked once more (queries.ts limiter): the clock is run through
// the wait, from a minute back so the line holds nothing back afterwards
async function waitedOut<T>(read: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ now: Date.now() - 60_000 })
  const done = read()
  await vi.advanceTimersByTimeAsync(7_000)
  vi.useRealTimers()
  return done
}
const series = (...pods: string[]) => ({ available: true, results: pods.map((pod, i) => ({ metric: { pod }, points: [{ t: TO / 1000 - 60, v: i }, { t: TO / 1000, v: i + 0.5 }] })) })

const answered = (data: RequestResult, at: number): ReadSnapshot => ({ skipped: false, pending: false, failed: false, data, dataUpdatedAt: at, errorUpdatedAt: 0 })
const onItsWay = (): ReadSnapshot => ({ skipped: false, pending: true, failed: false, dataUpdatedAt: 0, errorUpdatedAt: 0 })
const failedAt = (error: unknown, at: number): ReadSnapshot => ({ skipped: false, pending: false, failed: true, error, dataUpdatedAt: 0, errorUpdatedAt: at })

// the page's read of its runs, by the view each run names
function thePage() {
  let kept: Kept | null = null
  return (reads: ReadSnapshot[], view: string): PanelRead => {
    const out = panelReadOf(kept, reads, view)
    kept = out.kept
    return out.read
  }
}
const shown = (read: PanelRead, over: Partial<ExploreShown['ran']> = {}): ExploreShown => ({
  store: 'prometheus', cluster: 'kind-a', written: ran.expr, read,
  ran: { expr: ran.expr, kind: ran.kind, from: ran.from, to: ran.to, fromMs: ran.fromMs, toMs: ran.toMs, ...over },
})

// what the chat is told of a run, apart from the query, its range and the text in the box
const ABOUT_THE_RUN = ['screen', 'store', 'language', 'cluster', 'query', 'panel_kind', 'range']
const toldOf = (data: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => !ABOUT_THE_RUN.includes(key)))
// the keys that carry an answer: none goes to the chat while the answer drawn is older than a failed run
const ANSWER_KEYS = ['series', 'more_series', 'latest', 'log_lines', 'log_lines_cut', 'newest_lines', 'out_of_scope']

describe("Explore's run again of the same query", () => {
  const view = viewOf(ran)

  it('keeps the answer drawn when the run fails and tells the chat why, when it was read and how old, and none of its values', async () => {
    const page = thePage()
    answering(() => series('web-1', 'web-2'))
    page([answered(await run(), T0)], view)
    expect(stateOf(shown(page([onItsWay()], view)))).toBe('shown')
    refusing(502, 'the store did not answer')
    const read = page([failedAt(await fail(), T0 + 30_000)], view)
    expect(stateOf(shown(read))).toBe('refresh_failed')
    // the screen keeps drawing the answer before
    expect(read.result?.frames.map((f) => f.labels.pod)).toEqual(['web-1', 'web-2'])
    const layer = exploreLayer(shown(read))
    expect(layer.summary).toBe('Explore · PromQL on kind-a · timeseries · refresh failed; the screen still draws what was read 30 s before it, its values not sent')
    expect(toldOf(layer.data)).toEqual({
      state: 'refresh_failed', reason: 'the store did not answer',
      refresh_failed: { values_from: new Date(T0).toISOString(), failed_at: new Date(T0 + 30_000).toISOString(), age_s: 30 },
    })
    for (const key of ANSWER_KEYS) expect(layer.data).not.toHaveProperty(key)
    expect(JSON.stringify(layer)).not.toMatch(/web-1|web-2/)
  })

  it('keeps the limited state and the wait of a 429 after a success, and tells the chat none of the older values', async () => {
    const page = thePage()
    answering(() => series('web-1'))
    page([answered(await run(), T0)], view)
    const detail = 'too many dashboard queries: 240 a minute for each person on this server; the next in 7 s'
    refusing(429, detail, { 'retry-after': '7' })
    const read = page([failedAt(await waitedOut(fail), T0 + 10_000)], view)
    expect(stateOf(shown(read))).toBe('limited')
    const layer = exploreLayer(shown(read))
    expect(layer.summary).toBe('Explore · PromQL on kind-a · timeseries · read limit reached, the next read in 7 s; the screen still draws what was read 10 s before it, its values not sent')
    expect(toldOf(layer.data)).toEqual({
      state: 'limited', retry_after_s: 7, reason: detail,
      refresh_failed: { values_from: new Date(T0).toISOString(), failed_at: new Date(T0 + 10_000).toISOString(), age_s: 10 },
    })
    for (const key of ANSWER_KEYS) expect(layer.data).not.toHaveProperty(key)
    expect(JSON.stringify(layer)).not.toContain('web-1')
  })

  it('tells the chat none of the older log lines when a LogQL run fails after lines were drawn', async () => {
    const logRan = { ...ran, store: 'loki' as const, expr: '{app="web"} |= "timeout"', kind: 'logs' }
    const logView = viewOf(logRan)
    const runLogs = () => runRequest(panelRequests(panelOf({ store: 'loki', expr: logRan.expr, kind: 'logs' }, 'Result', 1000), {
      cluster: 'kind-a', fromMs: ran.fromMs, toMs: ran.toMs, widthPx: 1000, scope: { variables: [], fromMs: ran.fromMs, toMs: ran.toMs }, utcOffsetSec: 0,
    })[0])
    const page = thePage()
    answering(() => ({ lines: [{ ts: '2026-12-04T00:59:00Z', namespace: 'web', pod: 'web-1', container: 'app', line: 'upstream timeout after 30000 ms' }], truncated: false, bytes: 64 }))
    page([answered(await runLogs(), T0)], logView)
    refusing(502, 'the log store did not answer')
    const error = await runLogs().then(() => { throw new Error('the read did not fail') }, (e: unknown) => e)
    const read = page([failedAt(error, T0 + 20_000)], logView)
    const layer = exploreLayer({ store: 'loki', cluster: 'kind-a', written: logRan.expr, read, ran: { expr: logRan.expr, kind: 'logs', from: ran.from, to: ran.to, fromMs: ran.fromMs, toMs: ran.toMs } })
    expect(read.result?.logs).toHaveLength(1)
    expect(layer.summary).toBe('Explore · LogQL on kind-a · logs · refresh failed; the screen still draws what was read 20 s before it, its values not sent')
    expect(toldOf(layer.data)).toEqual({
      state: 'refresh_failed', reason: 'the log store did not answer',
      refresh_failed: { values_from: new Date(T0).toISOString(), failed_at: new Date(T0 + 20_000).toISOString(), age_s: 20 },
    })
    expect(JSON.stringify(layer)).not.toMatch(/upstream timeout|web-1|30000/)
  })

  it('clears it once a run is whole again', async () => {
    const page = thePage()
    answering(() => series('web-1'))
    page([answered(await run(), T0)], view)
    refusing(502, 'the store did not answer')
    expect(stateOf(shown(page([failedAt(await fail(), T0 + 30_000)], view)))).toBe('refresh_failed')
    answering(() => series('web-1', 'web-3'))
    const layer = exploreLayer(shown(page([answered(await run(), T0 + 60_000)], view)))
    expect(layer.summary).toBe('Explore · PromQL on kind-a · timeseries · 2 series')
    for (const key of ['refresh_failed', 'reason']) expect(layer.data).not.toHaveProperty(key)
  })
})

describe('a run of another query or range', () => {
  it('keeps nothing of the one before: reading, then failed, with no count or value of the other answer', async () => {
    const page = thePage()
    answering(() => series('web-1'))
    page([answered(await run(), T0)], viewOf(ran))
    const other = { ...ran, expr: 'sum(up)' }
    const reading = page([onItsWay()], viewOf(other))
    expect([stateOf(shown(reading, { expr: other.expr })), reading.result]).toEqual(['loading', null])
    refusing(502, 'the store did not answer')
    const read = page([failedAt(await fail(other.expr), T0 + 5_000)], viewOf(other))
    const layer = exploreLayer(shown(read, { expr: other.expr }))
    expect(layer.data).toMatchObject({ state: 'failed', reason: 'the store did not answer', query: 'sum(up)' })
    for (const key of ['refresh_failed', 'series', 'latest']) expect(layer.data).not.toHaveProperty(key)
  })

  it('is told apart by its store, cluster, query and range, not by the time the range resolved to or the panel kind', () => {
    const a = viewOf(ran)
    expect(viewOf({ ...ran })).toBe(a)
    expect(viewOf({ ...ran, kind: 'table', fromMs: 1, toMs: 2 } as typeof ran)).toBe(a)
    for (const over of [{ expr: 'up' }, { from: 'now-6h' }, { to: 'now-5m' }, { cluster: 'kind-b' }, { store: 'loki' as const }]) {
      expect(viewOf({ ...ran, ...over }), JSON.stringify(over)).not.toBe(a)
    }
  })
})
