import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ instant: vi.fn(), range: vi.fn(), list: vi.fn(), me: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: { list: api.list } }))
vi.mock('@/services/api', () => ({ api: { me: api.me } }))
vi.mock('@/services/personStorage', () => ({ personStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }))

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { mount, type Mounted } from './renderTest'
import AnnotationLayerToggle from './AnnotationLayerToggle'
import CopyToDashboardDialog from './edit/CopyToDashboardDialog'
import VariablesBar from './VariablesBar'
import { dashboardLayer } from './dashboardLayer'
import { dataOf, extendProbes, planProbes, PROBE_MAX } from './dataProbe'
import { endedSeries } from './panels/ended'
import { xySeries } from './panels/xy'
import { useDataProbes } from './useDataProbes'
import XYNotes from './panels/XYNotes'
import { runRequest, type Frame, type PanelContext } from './queries'
import { runTransforms } from './transforms'
import { framesToTables } from './transforms/types'
import { useAnnotations } from './useAnnotations'
import type { Panel } from './model'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const frame = (name: string, values: (number | null)[], over: Partial<Frame> = {}): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => 100 + i * 10), values, ...over })

describe('a histogram always ends, however wide the values are', () => {
  const run = (values: number[], bucketSize: number) => {
    const got = runTransforms(framesToTables([frame('w', values)]), [{ id: 'histogram', options: { bucketSize } }])
    const fields = (got.tables[0]?.fields ?? []).map((f) => f.values as number[])
    return { got, mins: fields[0] ?? [], counts: fields[2] ?? [] }
  }
  it.each([
    [[0, 9223372036854771712], 1],
    [[0, 1e16], 0.001],
    [[0, 1e300], 1e-300],
    [[-1e308, 1e308], 1],
    [[0, Infinity, NaN, 5], 1],
  ])('%j by %d', (values, size) => {
    const { mins, counts } = run(values, size)
    expect(mins.length).toBeLessThanOrEqual(1000)
    const finite = values.filter(Number.isFinite)
    if (Number.isFinite(Math.max(...finite) - Math.min(...finite))) expect(counts.reduce((a, b) => a + b, 0)).toBe(finite.length)
  })
  it('says which width it drew instead of the one set', () => {
    const { got } = run([0, 5, 1e6], 0.001)
    expect(got.steps[0].widened).toMatchObject({ asked: 0.001 })
    expect(got.steps[0].widened!.size).toBeGreaterThan(1000)
    expect(run([0, 5], 1).got.steps[0].widened).toBeUndefined()
  })
})

describe('a series that ended is told of the answer read, not of the next range', () => {
  it('is not told while a fresher range is on its way', () => {
    const requests = [{ kind: 'prometheus', refId: 'A', instant: false, end: 1060, step: 15 }]
    const result = { frames: [frame('a', [1], { times: [1000], step: 15, end: 1000 })] }
    expect(endedSeries(requests as never, result as never)).toBeNull()
  })
  it('keeps the end of the range on the frame', async () => {
    api.range.mockResolvedValueOnce({ available: true, results: [{ metric: {}, points: [{ t: 700, v: 1 }] }] })
    const got = await runRequest({ kind: 'prometheus', refId: 'A', cluster: 'c', expr: 'up', instant: false, start: 0, end: 1000, step: 15, interval: '15s' }, new AbortController().signal)
    expect(got.frames[0].end).toBe(1000)
  })
})

describe('an XY chart does not take another series for the x one', () => {
  const xy = { kind: 'xychart', options: { series: [{ x: 'x' }] } } as unknown as Panel
  const one = { of: { id: '1', name: 'one' } }
  const two = { of: { id: '2', name: 'two' } }
  it('leaves out a cluster with several series and no x', () => {
    const got = xySeries(xy, [frame('x', [1, 2], one), frame('y', [3, 4], one), frame('pod-a', [5, 6], two), frame('pod-b', [7, 8], two)])
    expect(got.xName).toBe('x')
    expect(got.xMissing).toBeUndefined()
    expect(got.left).toEqual(['two'])
    expect(got.series.map((s) => s.name)).toEqual(['y'])
  })
  it('says a named x is missing where the only series is drawn along time', () => {
    const got = xySeries({ kind: 'trend', ext: {}, options: { xField: 'x' } } as unknown as Panel, [frame('y', [3, 4])])
    expect(got).toMatchObject({ byTime: true, xMissing: 'x' })
    expect(renderToStaticMarkup(createElement(XYNotes, { pairs: got }))).toContain('dashboards.panel.xMissingTime')
  })
})

describe('copying a panel', () => {
  const row = (id: string, title: string) => ({ id, title, folder: '', provisioned: false, scope: { cluster: '*' } })
  const many = Array.from({ length: 300 }, (_, i) => row(`d${i}`, `Board ${String(i).padStart(3, '0')}`))
  const open = async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null,
      createElement(CopyToDashboardDialog, { panel: { kind: 'stat' } as unknown as Panel, fromId: 'from', fromTitle: 'f', onClose: closed }))))
    await mounted.settle()
    return mounted
  }
  const closed = vi.fn()
  const type = async (m: Mounted, text: string) => m.change(m.findAll((n) => n.attributes['data-testid'] === 'copy-to-filter' || n.nodeName === 'INPUT').find((n) => n.nodeName === 'INPUT')!, text)
  const me = { permissions_matrix: { '*': ['*'] } }

  it('searches all of the listed dashboards, and says when it cut what it shows', async () => {
    api.me.mockResolvedValue(me)
    api.list.mockResolvedValue({ items: many, more: false })
    const m = await open()
    expect(m.text()).toContain('dashboards.edit.copyTo.cut')
    await type(m, 'Board 250')
    expect(m.find('copy-to-d250')).not.toBeNull()
  })
  it('asks the service for no more than it shows, waits for it, and keeps what was picked', async () => {
    api.me.mockResolvedValue(me)
    api.list.mockImplementation((q: { q?: string }) => Promise.resolve(q.q ? { items: [row('far', 'Far board')], more: false } : { items: [row('a', 'A board')], more: true }))
    const m = await open()
    await type(m, 'Far')
    expect(m.find('copy-to-none')).toBeNull()
    for (let i = 0; i < 20; i++) await m.settle()
    expect(api.list.mock.calls.at(-1)![0]).toEqual({ q: 'Far', limit: 200 })
    await m.click(m.findAll((n) => n.attributes['data-testid'] === 'copy-to-far')[0] ?? m.find('copy-to-far'))
    await type(m, '')
    for (let i = 0; i < 20; i++) await m.settle()
    closed.mockReset()
    await m.click(m.find('copy-to-go'))
    expect(closed).toHaveBeenCalled()
  })
})

describe('the marks of a dashboard that were not all read', () => {
  const FROM = Date.parse('2026-12-01T00:00:00Z')
  const TO = Date.parse('2026-12-01T12:00:00Z')
  const NOW = Date.parse('2026-12-01T13:00:00Z')
  const cfg = { rollouts: true, events: 'warning' as const, namespace: '', queries: [] }
  const read = (data: unknown) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['dashboards', 'annotations', '', 13, 'Warning'], data)
    let got!: ReturnType<typeof useAnnotations>
    const Probe = () => {
      got = useAnnotations(cfg, true, FROM, TO, NOW, 'c1', '')
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
    return got
  }
  const event = (at: string) => ({ timestamp: at, last_seen: at, type: 'Warning', reason: 'R', involved_object: { kind: 'Pod', name: 'p', namespace: 'a' } })
  it('asks for warnings alone when only warnings are marked, and names the namespaces\' missing parts', () => {
    const got = read({ events: [event('2026-12-01T06:00:00Z')], rollout_history: [], summary: { not_read_in: { rollouts: 'ns a: forbidden', events: 'ns b: forbidden' } } })
    expect(got.marks).toHaveLength(1)
    expect(got.unread).toEqual(['rollout', 'warning'])
  })
  it('says from when the events were read where the list was cut', () => {
    const got = read({ events: [event('2026-12-01T06:00:00Z'), event('2026-12-01T09:00:00Z')], rollout_history: [], summary: { events_shown: 2, events_matching: 40 } })
    expect(got.cut).toEqual({ count: 2, since: Date.parse('2026-12-01T06:00:00Z') })
    expect(renderToStaticMarkup(createElement(AnnotationLayerToggle, { marks: got.marks, cut: got.cut, off: new Set<never>(), toggle: () => {} }))).toContain('dashboards.annotations.cut')
    expect(read({ events: [event('2026-12-01T06:00:00Z')], rollout_history: [], summary: { events_shown: 1, events_matching: 1 } }).cut).toBeUndefined()
  })
})

describe('a data condition on a row with more panels than it first asks', () => {
  const panel = (expr: string) => ({ kind: 'stat', queries: [{ refId: 'A', expr }] }) as unknown as Panel
  const logs = { kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] } as unknown as Panel
  const ctx = { cluster: 'c', range: 'r', fromMs: 0, toMs: 1000, scope: { variables: [], fromMs: 0, toMs: 1000 } } as unknown as PanelContext
  const answer = (keys: Iterable<string>, has = false) => Object.fromEntries([...keys].map((k) => [k, has]))
  const rows = (panels: Panel[][]) => panels.map((p, i) => ({ id: `row:${i}`, panels: p }))
  const named = (n: number, pre = 'm') => Array.from({ length: n }, (_, i) => panel(`${pre}${i}`))

  it('reads the others only when the first ones are all empty, and hides when all are', () => {
    const plan = planProbes(rows([named(6)]), ctx)
    expect(plan.requests.size).toBe(3)
    expect(extendProbes(plan, {}).requests.size).toBe(3)
    expect(extendProbes(plan, answer(plan.byId['row:0'], true)).requests.size).toBe(3)
    const more = extendProbes(plan, answer(plan.requests.keys()))
    expect(more.requests.size).toBe(6)
    expect(dataOf(more.byId['row:0'], answer(more.requests.keys()), more.partial.has('row:0'))).toBe(false)
    expect(dataOf(more.byId['row:0'], answer(plan.requests.keys()), more.partial.has('row:0'))).toBeUndefined()
  })
  it('never passes the limit, and does not hide a row it could not read in full', () => {
    const plan = planProbes(rows([named(20)]), ctx)
    const more = extendProbes(plan, answer(plan.requests.keys()))
    expect(more.requests.size).toBe(PROBE_MAX)
    expect(dataOf(more.byId['row:0'], answer(more.requests.keys()), more.partial.has('row:0'))).toBeUndefined()
  })
  it('gives back the share of a row that has a value, so that a later empty row is read whole', () => {
    const plan = planProbes(rows([named(9, 'v'), named(5, 'e')]), ctx)
    const first = { ...answer(plan.requests.keys()), [plan.byId['row:0'][0]]: true }
    const more = extendProbes(plan, first)
    expect(more.requests.size).toBe(8)
    expect(dataOf(more.byId['row:1'], answer(more.requests.keys()), more.partial.has('row:1'))).toBe(false)
    expect(more.left).toBe(0)
    // while the first row is not known yet its share is kept for it
    const unknown = extendProbes(plan, answer(plan.byId['row:1']))
    expect(unknown.requests.size).toBeLessThanOrEqual(PROBE_MAX)
    expect(unknown.partial.has('row:1')).toBe(true)
  })
  it('sends no more than the limit when two rows hold the same query, in whatever order they answer', () => {
    const plan = planProbes(rows([[...named(8, 'v'), panel('same')], [...named(10, 'e'), panel('same')]]), ctx)
    const early = extendProbes(plan, answer(plan.byId['row:1']))
    const late = extendProbes(plan, { ...answer(plan.requests.keys()), [plan.byId['row:0'][0]]: true })
    expect(new Set([...early.requests.keys(), ...late.requests.keys()]).size).toBeLessThanOrEqual(PROBE_MAX)
  })
  it('counts the rows the limit kept from being read whole', () => {
    const plan = planProbes(rows([named(9, 'a'), named(9, 'b')]), ctx)
    expect(extendProbes(plan, answer(plan.requests.keys())).left).toBe(1)
  })
  it('does not hide a row with a logs panel among its first three', () => {
    const plan = planProbes(rows([[panel('up'), logs]]), ctx)
    expect(dataOf(plan.byId['row:0'], answer(plan.requests.keys()), plan.partial.has('row:0'))).toBeUndefined()
  })
})

describe('the reads of a data condition at each refresh', () => {
  const panel = (i: number) => ({ kind: 'stat', queries: [{ refId: 'A', expr: `m${i}` }] }) as unknown as Panel
  const planAt = (hours: number) => { const toMs = hours * 3_600_000; return planProbes([{ id: 'row:0', panels: Array.from({ length: 6 }, (_, i) => panel(i)) }], { cluster: 'c', widthPx: 800, utcOffsetSec: 0, fromMs: toMs - 3_600_000, toMs, scope: { variables: [], fromMs: toMs - 3_600_000, toMs } } as unknown as PanelContext) }
  const count = async (value: number | null) => {
    api.instant.mockReset()
    api.instant.mockResolvedValue({ available: true, results: value === null ? [] : [{ metric: {}, value }] })
    const qc = new QueryClient()
    const Probe = ({ to }: { to: number }) => {
      useDataProbes(planAt(to), true)
      return null
    }
    const at = (to: number) => createElement(QueryClientProvider, { client: qc }, createElement(Probe, { to }))
    mounted = await mount(at(1))
    for (let i = 0; i < 3; i++) await mounted.settle()
    const first = api.instant.mock.calls.length
    await mounted.render(at(2))
    for (let i = 0; i < 3; i++) await mounted.settle()
    return [first, api.instant.mock.calls.length - first]
  }
  it('are three for a row with values and six for an empty one, each time', async () => {
    expect(await count(1)).toEqual([3, 3])
    await mounted!.unmount()
    expect(await count(null)).toEqual([6, 6])
  })
})

describe('the reads of several empty rows, whatever order their answers come in', () => {
  const rows = (count: number, size: number) => planProbes(Array.from({ length: count }, (_, r) => ({ id: `row:${r}`, panels: Array.from({ length: size }, (_, i) => ({ kind: 'stat', queries: [{ refId: 'A', expr: `r${r}_m${i}` }] }) as unknown as Panel) })), { cluster: 'c', widthPx: 800, utcOffsetSec: 0, fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } } as unknown as PanelContext)
  const sent = async (count: number, size: number, slow: (expr: string) => number) => {
    api.instant.mockReset()
    api.instant.mockImplementation((_c: string, expr: string) => new Promise((done) => setTimeout(() => done({ available: true, results: [] }), slow(expr))))
    const plan = rows(count, size)
    const Probe = () => {
      useDataProbes(plan, true)
      return null
    }
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)))
    for (let i = 0; i < 8; i++) await mounted.settle()
    return api.instant.mock.calls.length
  }
  it.each([
    ['two rows of 9, the first one slower', 2, 9, (e: string) => (e.startsWith('r0_') ? 40 : 1)],
    ['three rows of 6, the later ones quicker', 3, 6, (e: string) => (e.startsWith('r0_') ? 60 : e.startsWith('r1_') ? 30 : 1)],
  ])('%s: never more than the limit', async (_name, count, size, slow) => {
    expect(await sent(count, size, slow)).toBeLessThanOrEqual(PROBE_MAX)
  })
})

describe('an ad hoc filter box says its suggestions were cut', () => {
  it('for names and for values', async () => {
    const variable = { name: 'f', label: 'f', kind: 'adhoc', value: [], text: [], options: [], filters: [] }
    mounted = await mount(createElement(VariablesBar, { variables: [variable], onChange: () => {}, suggest: async () => ({ values: ['pod'], truncated: true }) } as never))
    const boxes = () => mounted!.findAll((n) => n.nodeName === 'INPUT')
    await (mounted.props(boxes()[0]).onFocus as () => void)()
    await mounted.settle()
    expect(mounted.text()).toContain('dashboards.variables.labelsCut')
    await mounted.change(boxes()[0], 'pod')
    await (mounted.props(boxes()[1]).onFocus as () => void)()
    await mounted.settle()
    expect(mounted.text()).toContain('dashboards.variables.adhocValuesCut')
  })
})

describe('the chat is told a library panel cannot be read', () => {
  it('with no count of dashboards', () => {
    const got = dashboardLayer({ id: 'd', title: 't', cluster: 'c', state: 'variables_loading', from: 'a', to: 'b', panels: 1, libraryPanels: [{ key: 'a', name: '', uses: 0, missing: true }] } as never, {})
    expect(got.summary).toContain('a cannot be read or is gone')
    expect(JSON.stringify(got.data)).not.toContain('used_by_dashboards')
  })
})

describe('the chat is told a library variable was not read', () => {
  const told = (over: object) => dashboardLayer({ id: 'd', title: 't', cluster: 'c', state: 'variables_loading', from: 'a', to: 'b', panels: 0, libraryVariables: [{ name: 'v', library: '', uses: 0, missing: false, ...over }] } as never, {})
  it.each([[{ unread: true }, '$v not read'], [{ missing: true }, '$v cannot be read or is gone']])('%j: with no count of dashboards', (over, words) => {
    const got = told(over)
    expect(got.summary).toContain(words)
    expect(JSON.stringify(got.data)).not.toContain('used_by_dashboards')
  })
  it('as unread, not as used by no dashboard', () => {
    const got = dashboardLayer({ id: 'd', title: 't', cluster: 'c', state: 'variables_loading', from: 'a', to: 'b', panels: 0, libraryVariables: [{ name: 'v', library: '', uses: 0, missing: false, unread: true }] } as never, {})
    expect(JSON.stringify(got.data)).toContain('"unread":true')
    expect(got.summary).toContain('$v not read')
  })
})
