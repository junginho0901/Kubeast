import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const post = vi.hoisted(() => vi.fn())
const aiState = vi.hoisted(() => ({ value: 'on' }))
const matrix = vi.hoisted(() => ({ value: {} as Record<string, string[]> }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { permissions_matrix: matrix.value } }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => aiState.value }))
vi.mock('@/services/api', () => ({ api: { me: () => undefined } }))
vi.mock('@/services/api/client', () => ({ client: { post } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))

import type { Panel } from '../model'
import { TOOL_PERMISSION } from './useAssist'
import { explainBody, nothingToExplain, useViewAssistAccess, useViewExplain, type ExplainInput } from './useViewAssist'

// The AI help on the dashboard's view: the menu item and the fix button are there only with ai on and the grants, and the
// explanation is one request, made when it is run, with the queries as the view reads them and no value.

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const panel: Panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', store: 'prometheus', expr: 'sum(rate(x{namespace="$namespace"}[$__rate_interval]))' }] }
const input: ExplainInput = {
  cluster: 'c1', dashboardId: 'd1', panel, title: 'CPU', time: { from: 'now-6h', to: 'now' },
  ctx: {
    cluster: 'c1', fromMs: TO - 6 * 3_600_000, toMs: TO, utcOffsetSec: 0,
    scope: { variables: [{ name: 'namespace', kind: 'query', value: ['web'], text: ['web'], options: ['web'] }], fromMs: TO - 6 * 3_600_000, toMs: TO },
  },
}
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
  aiState.value = 'on'
  matrix.value = { c1: [TOOL_PERMISSION, 'resource.dashboard.read', 'resource.dashboard.write'] }
})

describe('what the view offers of the AI help', () => {
  it('offers the explanation and the fix with ai on and the grants held', () => {
    expect(fakeRender(() => useViewAssistAccess('c1', 'c1'))).toEqual({ explain: true, fix: true })
  })

  it('offers the explanation alone without the write grant', () => {
    matrix.value = { c1: [TOOL_PERMISSION, 'resource.dashboard.read'] }
    expect(fakeRender(() => useViewAssistAccess('c1', 'c1'))).toEqual({ explain: true, fix: false })
  })

  it('offers nothing with ai off, without the assist grant, or without the dashboard read', () => {
    aiState.value = 'off'
    expect(fakeRender(() => useViewAssistAccess('c1', 'c1'))).toEqual({ explain: false, fix: false })
    aiState.value = 'on'
    matrix.value = { c1: ['resource.dashboard.read', 'resource.dashboard.write'] }
    expect(fakeRender(() => useViewAssistAccess('c1', 'c1'))).toEqual({ explain: false, fix: false })
    matrix.value = { c1: [TOOL_PERMISSION, 'resource.dashboard.write'] }
    expect(fakeRender(() => useViewAssistAccess('c1', 'c1'))).toEqual({ explain: false, fix: false })
  })
})

describe('the explanation of a panel on the view', () => {
  it('asks nothing until it is run', async () => {
    fakeRender(() => useViewExplain(input))
    await tick()
    expect(post).not.toHaveBeenCalled()
  })

  it('sends the explain task once with the cluster in the header, the variables written in, and no metric list', () => {
    const body = explainBody(input)
    expect(body.task).toBe('explain_panel')
    expect(body.actions).toEqual([])
    expect(body.metrics).toEqual([])
    expect(body.panel.queries[0].expr).toBe('sum(rate(x{namespace="web"}[1m0s]))')
    expect(JSON.stringify(body)).not.toMatch(/"cluster"/)
  })

  it('names the unit each query is written in, not the panel\'s default for all', () => {
    const mixed: Panel = {
      kind: 'timeseries', title: 'Ops', queries: [{ refId: 'A', expr: 'cpu' }, { refId: 'B', expr: 'mem' }],
      fieldDefaults: { unit: 'percent' }, overrides: [{ matcher: { kind: 'byRefId', value: 'B' }, set: { unit: 'bytes' } }],
    }
    expect(explainBody({ ...input, panel: mixed, title: 'Ops' }).panel).toMatchObject({ title: '(units: A percent, B bytes) Ops', unit: '' })
    // the units are named by query, so a hidden one in the list shifts nothing
    const hidden: Panel = { ...mixed, queries: [{ refId: 'H', expr: 'h', hide: true }, ...mixed.queries!] }
    expect(explainBody({ ...input, panel: hidden, title: 'Ops' }).panel.title).toBe('(units: A percent, B bytes) Ops')
  })

  it('T12: sends an SLO panel\'s own objective, service and expected codes, and none for another kind', () => {
    const slo: Panel = { kind: 'slo', title: 'SLO', queries: panel.queries, options: { objective: 99.5, service: 'api', expected: { '*': ['503'] } } }
    expect(explainBody({ ...input, panel: slo }).panel).toMatchObject({ slo: { objective: 99.5, service: 'api', expected: { '*': ['503'] } } })
    expect('slo' in explainBody(input).panel).toBe(false)
  })

  it('makes one request however often it is run, and keeps the answer and what was read', async () => {
    post.mockResolvedValue({ data: { say: 'CPU is flat.', actions: [], ask: [], dropped: [], tries: 0, summary: { reads: 1 } } })
    const first = fakeRender(() => useViewExplain(input))
    await first.run()
    await first.run()
    const done = fakeRender(() => useViewExplain(input))
    expect(post).toHaveBeenCalledTimes(1)
    const [path, , config] = post.mock.calls[0]
    expect(path).toBe('/ai/screen-assist')
    expect(config.headers).toEqual({ 'X-Cluster-Name': 'c1' })
    expect(done.explanation).toBe('CPU is flat.')
    expect(done.readSummary).toEqual({ reads: 1 })
  })

  it('says why when the request fails', async () => {
    post.mockRejectedValue({ response: { data: { detail: 'budget used' } } })
    await fakeRender(() => useViewExplain(input)).run()
    expect(fakeRender(() => useViewExplain(input)).failure).toBe('budget used')
  })
})

describe('an explanation with nothing to say, or an answer that is no text', () => {
  const run = async (i: ExplainInput) => {
    await fakeRender(() => useViewExplain(i)).run()
    return fakeRender(() => useViewExplain(i))
  }
  const logs: Panel = { kind: 'logs', title: 'L', queries: [{ refId: 'A', store: 'loki', expr: '{app="x"}' }] }

  it('asks nothing when no query is read and nothing was drawn, and names the queries', async () => {
    const done = await run({ ...input, panel: logs, shown: { log_lines: 0 } })
    expect(post).not.toHaveBeenCalled()
    expect(done.notAsked).toEqual(['A'])
  })

  it('asks when lines were drawn, when the screen does not know what was drawn, and for a query that counts', () => {
    expect(nothingToExplain({ ...input, panel: logs, shown: { log_lines: 3 } })).toBeNull()
    expect(nothingToExplain({ ...input, panel: logs })).toBeNull()
    expect(nothingToExplain({ ...input, shown: { series: 0 } })).toBeNull()
    const count: Panel = { kind: 'timeseries', title: 'C', queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({app="x"}[5m]))' }] }
    expect(nothingToExplain({ ...input, panel: count, shown: {} })).toBeNull()
  })

  it('asks nothing for a panel that sends no query', () => {
    expect(nothingToExplain({ ...input, panel: { kind: 'timeseries', title: 'E', queries: [{ refId: 'A', expr: '' }] } })).toEqual(['A'])
  })

  it('says an answer could not be read instead of showing nothing', async () => {
    post.mockResolvedValue({ data: { say: '', actions: [], ask: [], dropped: [], invalid: true } })
    const done = await run(input)
    expect(done.unreadable).toBe(true)
    expect(done.explanation).toBe('')
  })

  it('takes an empty answer of a server without `cut` as unreadable', async () => {
    post.mockResolvedValue({ data: { say: '', actions: [], ask: [], dropped: [] } })
    expect((await run(input)).unreadable).toBe(true)
  })

  it('keeps the start of a cut answer and says it was cut', async () => {
    post.mockResolvedValue({ data: { say: 'CPU is', actions: [], ask: [], dropped: [], invalid: false, cut: true } })
    const done = await run(input)
    expect(done).toMatchObject({ explanation: 'CPU is', cut: true, unreadable: false })
  })
})

describe('an answer for which nothing was read, and panels that have no query', () => {
  const run = async (i: ExplainInput) => {
    await fakeRender(() => useViewExplain(i)).run()
    return fakeRender(() => useViewExplain(i))
  }
  const none = { say: '', actions: [], ask: [], dropped: [], invalid: false, model: '', summary: { reads: 1, queries: [], notes: ['A: the read was refused or failed (503)'] } }

  it('keeps the reasons of a server that asked no model, and does not call it unreadable', async () => {
    post.mockResolvedValue({ data: none })
    const done = await run(input)
    expect(done).toMatchObject({ unreadable: false, serverNotRead: true, explanation: '' })
    expect(done.readSummary?.notes).toEqual(['A: the read was refused or failed (503)'])
    expect(done.estimate).toBeNull()
  })

  it('takes an empty text of a model that was asked, or a cut answer with no text, as unreadable', async () => {
    post.mockResolvedValue({ data: { ...none, model: 'm' } })
    expect((await run(input)).unreadable).toBe(true)
    fakeUnmount()
    post.mockResolvedValue({ data: { say: '', actions: [], ask: [], dropped: [], cut: true } })
    expect((await run(input)).unreadable).toBe(true)
    fakeUnmount()
    post.mockResolvedValue({ data: null })
    expect((await run(input)).unreadable).toBe(true)
  })

  it('asks for a kind that reads for itself, a text and a panel with no query', () => {
    for (const kind of ['alertlist', 'dashlist', 'annolist', 'nodeGraph', 'issues', 'text']) {
      expect(nothingToExplain({ ...input, panel: { kind, title: 'T' } as Panel }), kind).toBeNull()
    }
    expect(nothingToExplain({ ...input, panel: { kind: 'canvas', title: 'P', queries: [] } as Panel })).toBeNull()
  })

  it('asks for a VictoriaLogs query of a screen that was not told the log store', () => {
    for (const expr of ['app:x | stats count()', 'app:x']) {
      expect(nothingToExplain({ ...input, panel: { kind: expr === 'app:x' ? 'logs' : 'timeseries', title: 'V', queries: [{ refId: 'A', store: 'victorialogs', expr }] } }), expr).toBeNull()
    }
  })
})
