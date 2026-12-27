import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { queryApi } from './api'
import { planProbes, dataOf } from './dataProbe'
import { fillLinkedVariables } from './libraryVariables'
import { makeVariableFetcher, readLabelNames, type Frame, type PanelContext } from './queries'
import { hostCells } from './panels/hostmap'
import { boxStats } from './panels/boxplot'
import { xySeries } from './panels/xy'
import { runTransforms } from './transforms'
import { framesToTables } from './transforms/types'
import TraceInsights from './traces/TraceInsights'
import AnnotationLayerToggle from './AnnotationLayerToggle'
import { useAnnotations } from './useAnnotations'
import { searchedTargets } from './edit/copyToDashboard'
import type { Dashboard, Panel } from './model'

const frame = (name: string, values: (number | null)[], over: Partial<Frame> = {}): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => 100 + i * 10), values, ...over })
const fetcher = () => makeVariableFetcher((_k, read) => read())

describe('a list the server cut says so', () => {
  it('query_result() variables (10-K5)', async () => {
    const spy = vi.spyOn(queryApi, 'range').mockResolvedValue({ available: true, more: 3, results: [{ metric: { a: '1' }, points: [{ t: 1, v: 1 }] }] } as never)
    const got = await fetcher()({ fn: 'query_result', expr: 'up', store: 'prometheus', cluster: 'c', fromMs: 0, toMs: 1000 } as never)
    expect(Array.isArray(got) ? undefined : got.truncated).toBe(true)
    spy.mockRestore()
  })
  it('group-by label names (11-NC-2)', async () => {
    const spy = vi.spyOn(queryApi, 'labels').mockResolvedValue({ names: ['a', 'b'], truncated: true } as never)
    expect(await readLabelNames('c', { fromMs: 0, toMs: 1000 }, new AbortController().signal)).toEqual({ names: ['a', 'b'], truncated: true })
    spy.mockRestore()
  })
})

describe('a row asks its first three panels (4-23)', () => {
  const panel = (expr: string) => ({ kind: 'stat', queries: [{ refId: 'A', expr }] }) as unknown as Panel
  const ctx = { cluster: 'c', range: 'r', fromMs: 0, toMs: 1000, scope: { variables: [], fromMs: 0, toMs: 1000 } } as unknown as PanelContext
  it('does not say "no data" of a row whose other panels were not asked', () => {
    const plan = planProbes([{ id: 'row:0', panels: ['a', 'b', 'c', 'd'].map(panel) }], ctx)
    const answers = Object.fromEntries(plan.byId['row:0'].map((k) => [k, false]))
    expect(dataOf(plan.byId['row:0'], answers, plan.partial.has('row:0'))).toBeUndefined()
    const whole = planProbes([{ id: 'row:0', panels: ['a', 'b', 'c'].map(panel) }], ctx)
    expect(dataOf(whole.byId['row:0'], answers, whole.partial.has('row:0'))).toBe(false)
  })
})

describe('a library variable that was not read (1-17)', () => {
  const doc = { spec: { variables: [{ name: 'v', kind: 'query', libraryVariable: { id: 'x' } }] } } as unknown as Dashboard
  const failing = (status: number) => fillLinkedVariables(doc, () => Promise.reject({ response: { status } }))
  it('is not called missing when the read failed', async () => {
    expect((await failing(502)).spec.variables![0].libraryVariable).toMatchObject({ missing: true, unread: true })
    expect((await failing(404)).spec.variables![0].libraryVariable?.unread).toBeUndefined()
    expect((await failing(403)).spec.variables![0].libraryVariable?.unread).toBeUndefined()
  })
})

describe('drawings', () => {
  it('a host map cell with no value is not "ok" (10-K13)', () => {
    const panel = { kind: 'hostmap' } as unknown as Panel
    expect(hostCells(panel, [frame('a', [null])]).cells[0].state).toBe('none')
  })
  it('a box plot keeps the furthest outliers of both sides (10-K20)', () => {
    const values = [...Array.from({ length: 200 }, () => 10), ...Array.from({ length: 30 }, (_, i) => -100 - i), ...Array.from({ length: 30 }, (_, i) => 100 + i)]
    const box = boxStats('a', values)!
    expect(box.outliers).toHaveLength(20)
    expect(box.outliers).toContain(129)
    expect(box.outliers).toContain(-129)
  })
  it('a histogram past 1000 buckets widens them and keeps every value in its own (11-NC-1)', () => {
    const run = runTransforms(framesToTables([frame('w', [0, 5, 1e6])]), [{ id: 'histogram', options: { bucketSize: 0.001 } }]) as unknown as { tables: { fields: { values: number[] }[] }[] }
    const [mins, , counts] = run.tables[0].fields.map((f) => f.values)
    expect(mins.length).toBeLessThanOrEqual(1000)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(3)
    expect(counts[counts.length - 1]).toBe(1)
  })
  it('XY says the named x series is not there (10-K21)', () => {
    const panel = { kind: 'trend', ext: {}, options: { xField: 'nope' } } as unknown as Panel
    expect(xySeries(panel, [frame('a', [1, 2]), frame('b', [3, 4])]).xMissing).toBe('nope')
  })
  it('XY names the clusters it leaves out for want of an x series (12-E14)', () => {
    const panel = { kind: 'xychart', options: { series: [{ x: 'x' }] } } as unknown as Panel
    const one = { of: { id: '1', name: 'one' } }
    const two = { of: { id: '2', name: 'two' } }
    const got = xySeries(panel, [frame('x', [1], one), frame('y', [2], one), frame('y', [3], two)])
    expect(got.left).toEqual(['two'])
  })
  it('each trace keeps its own cluster in the service search links', () => {
    const trace = (id: string, service: string) => ({ traceId: id, spans: [{ spanId: id, service, name: 'n', start: '2026-01-01T00:00:00Z', durationMs: 1 }], total: 1, hidden: 0, errors: 0, truncated: false })
    const out = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(TraceInsights, { traces: [trace('a', 'web'), trace('b', 'db')], clusters: ['east', 'west'] })))
    const hrefs = [...out.matchAll(/href="([^"]*)"/g)].map((m) => decodeURIComponent(m[1].replace(/&amp;/g, '&').replace(/\+/g, ' ')))
    expect(hrefs.find((h) => h.includes('"db"'))).toContain('cluster=west')
    expect(hrefs.find((h) => h.includes('"web"'))).toContain('cluster=east')
  })
})

describe('marks that were not read (10-K22)', () => {
  const cfg = { rollouts: true, events: 'all' as const, namespace: '', queries: [] }
  it('are named, and the line is drawn though there is no mark', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
    const key = ['dashboards', 'annotations', '', 1, '']
    qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: 'error', error: new Error('down') })
    let got: unknown
    const Probe = () => {
      const a = useAnnotations(cfg, true, 0 + 1000, 3000, 4000, 'c1', '', false)
      got = a.unread
      return createElement(AnnotationLayerToggle, { marks: a.marks, unread: a.unread, off: new Set<never>(), toggle: () => {} })
    }
    const out = renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
    expect(got).toEqual(['rollout', 'warning', 'event'])
    expect(out).toContain('data-testid="annotations-unread"')
  })
})

describe('the copy window past the first page (13-F11)', () => {
  const row = (id: string, title: string) => ({ id, title, folder: '', scope: { cluster: 'a' } }) as never
  const me = { permissions_matrix: { a: ['resource.dashboard.write'] } }
  it('adds what a search found beyond the listed ones, once each', () => {
    expect(searchedTargets([row('1', 'Alpha')], [row('1', 'Alpha'), row('2', 'Alpha two')], me as never, 'x').map((d) => d.id)).toEqual(['1', '2'])
  })
})
