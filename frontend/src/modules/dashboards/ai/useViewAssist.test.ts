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
import { explainBody, useViewAssistAccess, useViewExplain, type ExplainInput } from './useViewAssist'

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
