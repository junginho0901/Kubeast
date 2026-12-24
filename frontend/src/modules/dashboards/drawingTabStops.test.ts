import { afterEach, describe, expect, it, vi } from 'vitest'

// The flame graphs and the node graph are one Tab stop each, the arrows moving among their marks, and they are named
// groups: an image role would hide the buttons in them.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => `${key}|${JSON.stringify(o ?? {})}` }),
}))

import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import FlameGraphPanel from './panels/FlameGraphPanel'
import { layoutOf } from './panels/nodeGraph'
import { GraphDrawing } from './panels/NodeGraphPanel'
import type { PanelResult } from './panels/common'
import FlameView from './profiles/FlameView'
import { buildTree, stacksOf } from './panels/flame/model'
import TraceFlame from './traces/TraceFlame'

afterEach(() => fakeUnmount())

type El = { type: unknown; props: Record<string, any> }
const all = (tree: unknown, match: (p: Record<string, any>, type: unknown) => boolean) => elementsOf(tree, match) as El[]
const byId = (tree: unknown, id: string) => all(tree, (p) => p['data-testid'] === id)
const stops = (marks: El[]) => marks.map((m) => m.props.tabIndex)
const oneStop = (marks: El[]) => {
  expect(marks.length).toBeGreaterThan(1)
  expect(stops(marks).filter((n) => n === 0)).toHaveLength(1)
  expect(stops(marks).filter((n) => n === -1)).toHaveLength(marks.length - 1)
}
const press = (mark: El, key: string) => mark.props.onKeyDown({ key, preventDefault: () => undefined, shiftKey: false })

const frame = (name: string, v: number) => ({ refId: 'A', name, labels: {}, times: [1], values: [v] })
const frames = [frame('a;b;c', 6), frame('a;b', 2), frame('a;d', 4)]

describe('a drawing of many marks is one Tab stop', () => {
  it('the flame graph panel', () => {
    const result: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
    const draw = () => fakeRender(() => FlameGraphPanel({ panel: { kind: 'flamegraph' }, title: '', result, fromMs: 0, toMs: 1000, tableView: false }))
    let tree = draw()
    oneStop(byId(tree, 'flame-rect'))
    expect(byId(tree, 'flame-svg')[0].props.role).toBe('group')
    press(byId(tree, 'flame-rect')[0], 'ArrowRight')
    tree = draw()
    expect(stops(byId(tree, 'flame-rect')).indexOf(0)).toBe(1)
  })

  it('the profile and the trace flame graphs', () => {
    const tree = buildTree(stacksOf(frames.map((f, i) => ({ name: f.name, labels: {}, weight: f.values[0], index: i }))))
    const profile = fakeRender(() => FlameView({ tree, search: '', valueMode: 'total' }))
    oneStop(byId(profile, 'profile-flame-rect'))
    expect(byId(profile, 'profile-flame-svg')[0].props.role).toBe('group')
    fakeUnmount()
    const span = (id: string, parent: string | undefined, name: string) => ({ spanId: id, parentSpanId: parent, name, service: 's', startMs: 0, durationMs: parent ? 1 : 3 })
    const trace = fakeRender(() => TraceFlame({ spans: [span('1', undefined, 'root'), span('2', '1', 'x'), span('3', '1', 'y')] as never }))
    oneStop(byId(trace, 'trace-flame-rect'))
    expect(byId(trace, 'trace-flame-svg')[0].props.role).toBe('group')
  })

  it('draws a frame\'s words with an edge of the ground around each letter, over any series colour', () => {
    const result: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
    const tree = fakeRender(() => FlameGraphPanel({ panel: { kind: 'flamegraph' }, title: '', result, fromMs: 0, toMs: 1000, tableView: false }))
    const words = all(tree, (p, type) => type === 'text' && p.fontSize === 10)
    expect(words.length).toBeGreaterThan(0)
    for (const w of words) expect(w.props.style).toEqual({ fill: 'var(--color-ink)', stroke: 'var(--color-slate-900)', paintOrder: 'stroke' })
  })

  it('the node graph, its boxes and its lines together', () => {
    const end = (name: string) => ({ id: `n/Deployment/${name}`, namespace: 'n', kind: 'Deployment', name })
    const calls = {
      available: true, sources: [], paths: [], suspects: [], edges_total: 1,
      edges: [{ from: end('web'), to: end('api'), sources: ['traces'], requests: 5, errors: 0, error_ratio: 0 }],
    }
    const layout = layoutOf(calls as never, { errorsOnly: false })
    const tree = fakeRender(() => GraphDrawing({ layout, calls: calls as never }))
    const marks = [...byId(tree, 'nodegraph-node'), ...byId(tree, 'nodegraph-edge-hit')]
    oneStop(marks)
    expect(byId(tree, 'nodegraph-svg')[0].props.role).toBe('group')
  })
})
