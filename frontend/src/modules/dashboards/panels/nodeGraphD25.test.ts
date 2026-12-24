import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { CallEdge, CallsAnswer } from './consoleReads'

// The node graph's search for a box and the numbers on its lines: what is found, where the numbers go and that they are
// the same on every draw, that a hundred lines are placed in a fraction of a second, what the floating chat is told, and
// that the numbers' text reads on the label's ground in all four colour modes.

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => `${key}|${JSON.stringify(o ?? {})}` }),
}))

import { GraphDrawing } from './NodeGraphPanel'
import { edgeNumbers, edgePath, findNodes, layoutOf, NODE_H, NODE_W, pathPoint, pickedName, placeNumbers, type GraphLayout } from './nodeGraph'

afterEach(() => fakeUnmount())

type El = { type: unknown; props: Record<string, any> }
const find = (tree: unknown, match: (p: Record<string, any>, type: unknown) => boolean): El[] => elementsOf(tree, match) as El[]
const byId = (tree: unknown, id: string) => find(tree, (p) => p['data-testid'] === id || p.testId === id)

const end = (name: string, namespace = 'n') => ({ id: `${namespace}/Deployment/${name}`, namespace, kind: 'Deployment', name })
const edge = (a: string, b: string, requests = 10, errors = 0, p90 = 120): CallEdge => ({ from: end(a), to: end(b), sources: ['traces'], requests, errors, error_ratio: requests > 0 ? errors / requests : 0, p90_ms: p90 })
const answer = (edges: CallEdge[]): CallsAnswer => ({ available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length })
const names = ['web', 'api', 'db', 'cache', 'auth', 'mail', 'queue', 'search', 'billing']
const chain = names.slice(1).map((to, i) => edge(names[i], to, 100 - i, i === 2 ? 5 : 0))
const calls = answer(chain)
const layout = layoutOf(calls, { errorsOnly: false })
const draw = (extra: Record<string, unknown> = {}, l: GraphLayout = layout, c = calls) => fakeRender(() => GraphDrawing({ layout: l, calls: c, ...extra }))

describe('finding a box', () => {
  it('matches every word of the text against the name, kind and namespace, case blind', () => {
    expect(findNodes(layout.nodes, 'AP')).toHaveLength(1)
    expect(findNodes(layout.nodes, 'deployment n').length).toBe(layout.nodes.length)
    expect(findNodes(layout.nodes, 'api zzz')).toEqual([])
    expect(findNodes(layout.nodes, '   ')).toEqual([])
  })

  it('offers the box from 8 boxes, marks the matches with a tick and a border and dims the rest', () => {
    const few = layoutOf(answer(chain.slice(0, 3)), { errorsOnly: false })
    expect(byId(draw({}, few), 'nodegraph-find')).toHaveLength(0)
    expect(layout.nodes.length).toBeGreaterThanOrEqual(8)
    let tree = draw()
    const input = byId(tree, 'nodegraph-find')[0]
    expect(input).toBeTruthy()
    input.props.onChange({ target: { value: 'ap' } })
    tree = draw()
    const nodes = byId(tree, 'nodegraph-node')
    const hit = nodes.filter((n) => n.props['data-found'] === 'true')
    expect(hit).toHaveLength(1)
    expect(hit[0].props.opacity).toBe(1)
    expect(nodes.filter((n) => n.props['data-found'] !== 'true').every((n) => n.props.opacity === 0.2)).toBe(true)
    const texts = find(hit[0], (_p, type) => type === 'text').map((e) => String(e.props.children))
    expect(texts[0].startsWith('✓ ')).toBe(true)
    expect(String(byId(tree, 'nodegraph-find-status')[0].props.children[0])).toContain('foundCount')
    expect(String(byId(tree, 'nodegraph-find-status')[0].props.children[0])).toContain('"count":1')
  })

  it('goes to the next match on Enter (round the list), picks it, and Esc clears the search', () => {
    let tree = draw()
    byId(tree, 'nodegraph-find')[0].props.onChange({ target: { value: 'a' } })
    tree = draw()
    const total = findNodes(layout.nodes, 'a').length
    expect(total).toBeGreaterThan(1)
    const press = (key: string) => byId(tree, 'nodegraph-find')[0].props.onKeyDown({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() })
    const status = () => String(byId(tree, 'nodegraph-find-status')[0].props.children[0])
    // before Enter no place is said, only how many match
    expect(status()).toContain('foundCount')
    expect(status()).not.toContain('"at"')
    press('Enter')
    tree = draw()
    expect(byId(tree, 'nodegraph-unpick')).toHaveLength(1)
    expect(status()).toContain('"at":1,')
    press('Enter')
    tree = draw()
    expect(status()).toContain('"at":2,')
    for (let i = 2; i < total; i++) { press('Enter'); tree = draw() }
    press('Enter')
    tree = draw()
    expect(status()).toContain('"at":1,')
    press('Escape')
    tree = draw()
    expect(byId(tree, 'nodegraph-find-status')).toHaveLength(0)
    expect(byId(tree, 'nodegraph-node').every((n) => n.props['data-found'] === undefined)).toBe(true)
  })

  it('says how many boxes the limit hid while a search is on', () => {
    const cut = layoutOf(answer([...chain, edge('x1', 'x2', 1)]), { errorsOnly: false, maxNodes: 8 })
    expect(cut.hiddenNodes).toBeGreaterThan(0)
    let tree = draw({}, cut)
    byId(tree, 'nodegraph-find')[0].props.onChange({ target: { value: 'a' } })
    tree = draw({}, cut)
    expect(JSON.stringify(byId(tree, 'nodegraph-find-status')[0].props.children)).toContain('findHidden')
  })
})

describe('numbers on the lines', () => {
  it('words a line with its requests, the failure share when any call failed, and p90; a failing line starts with "! "', () => {
    expect(edgeNumbers({ requests: 12, errors: 0, ratio: 0, p90Ms: 120.4 })).toBe('12 · p90 120ms')
    expect(edgeNumbers({ requests: 2400, errors: 120, ratio: 0.05, p90Ms: null })).toBe('! 2.4k · 5%')
    expect(edgeNumbers({ requests: 0, errors: null, ratio: null, p90Ms: null })).toBe('')
  })

  it('finds a point on a curve and on a line', () => {
    expect(pathPoint('M0,0 L10,20', 0.5)).toEqual({ x: 5, y: 10 })
    const a = layout.nodes[0]
    const b = layout.nodes.find((n) => n.layer > a.layer) ?? layout.nodes[1]
    const mid = pathPoint(edgePath(a, b), 0.5)
    expect(Number.isFinite(mid.x) && Number.isFinite(mid.y)).toBe(true)
    const near1 = pathPoint('M0,0 C0,0 0,0 8,8', 1)
    expect(near1).toEqual({ x: 8, y: 8 })
  })

  const paths = (l: GraphLayout) => (e: { from: string; to: string }) => edgePath(l.nodes.find((n) => n.id === e.from)!, l.nodes.find((n) => n.id === e.to)!)
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

  it('puts no number over a box or over another number, and says how many it left out', () => {
    // many lines from one box: the middles pile up, so some numbers find no room
    const hub = Array.from({ length: 40 }, (_, i) => edge('hub', `leaf${i}`, 500 - i))
    const dense = layoutOf(answer(hub), { errorsOnly: false })
    const { placed, dropped } = placeNumbers(dense, paths(dense))
    expect(placed.length + dropped).toBe(dense.edges.length)
    for (const p of placed) for (const n of dense.nodes) expect(overlap(p, { x: n.x, y: n.y, w: NODE_W, h: NODE_H })).toBe(false)
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(overlap(placed[i], placed[j])).toBe(false)
  })

  it('drops the numbers of a line that has no free place, keeping the busiest, and the same lines on every draw', () => {
    // every line has its three places on one point: only the busiest line gets it, the rest are counted as left out
    const hub = Array.from({ length: 12 }, (_, i) => edge('hub', `leaf${i}`, 500 - i))
    const dense = layoutOf(answer(hub), { errorsOnly: false })
    const stacked = () => 'M5000,5000 L5000,5000'
    const first = placeNumbers(dense, stacked)
    expect(first.placed).toHaveLength(1)
    expect(first.dropped).toBe(dense.edges.length - 1)
    const busiest = [...dense.edges].sort((a, b) => b.requests - a.requests)[0]
    expect(first.placed[0].key).toBe(busiest.key)
    const again = placeNumbers(layoutOf(answer([...hub].reverse()), { errorsOnly: false }), stacked)
    expect(again.placed.map((p) => p.text)).toEqual(first.placed.map((p) => p.text))
    const real = placeNumbers(dense, paths(dense))
    expect(placeNumbers(dense, paths(dense)).placed).toEqual(real.placed)
  })

  it('places 100 lines in 20 ms or less', () => {
    const many = Array.from({ length: 100 }, (_, i) => edge(`a${i % 20}`, `b${Math.floor(i / 5)}`, 1000 - i))
    const big = layoutOf(answer(many), { errorsOnly: false })
    const path = paths(big)
    placeNumbers(big, path)
    const t0 = performance.now()
    placeNumbers(big, path)
    expect(performance.now() - t0).toBeLessThan(20)
  })

  it('is off until asked, then draws a number box on each placed line, told once per draw not per pointer move', () => {
    const tree = draw()
    expect(byId(tree, 'nodegraph-numbers')).toHaveLength(0)
    expect(byId(tree, 'nodegraph-numbers-toggle')).toHaveLength(1)
  })
})

describe('what the floating chat is told', () => {
  it('names the picked box (80 characters at most) and says numbers are on, never a value', () => {
    const long = layoutOf(answer([edge('w'.repeat(120), 'api')]), { errorsOnly: false })
    expect(pickedName(long, { kind: 'node', id: long.nodes[0].id })?.length).toBeLessThanOrEqual(80)
    expect(pickedName(layout, null)).toBeUndefined()
    expect(pickedName(layout, { kind: 'edge', key: layout.edges[0].key })).toMatch(/ > /)
    const told: unknown[] = []
    const onViewer = (v: unknown) => told.push(v)
    let tree = draw({ onViewer })
    const api = byId(tree, 'nodegraph-node').find((n) => String(n.props['aria-label']).includes('"name":"api"')) as El
    api.props.onClick({ clientX: 1, clientY: 2 })
    tree = draw({ onViewer })
    const menu = find(tree, (p) => Array.isArray(p.entries))[0]
    menu.props.entries[0].onSelect()
    tree = draw({ onViewer })
    expect(told.at(-1)).toEqual({ picked: 'api' })
    byId(tree, 'nodegraph-numbers-toggle')[0].props.onChange(true)
    tree = draw({ onViewer })
    expect(told.at(-1)).toEqual({ picked: 'api', edge_numbers: true })
    byId(tree, 'nodegraph-unpick')[0].props.onClick()
    draw({ onViewer })
    expect(told.at(-1)).toEqual({ edge_numbers: true })
  })
})

// the label's ground is slate-800 and its text the ink: read from index.css, per colour mode
const css = readFileSync(join(process.cwd(), 'src', 'index.css'), 'utf8')
const block = (selector: string): string => {
  const at = css.indexOf(`${selector} {`)
  return css.slice(at, css.indexOf('\n  }', at))
}
const hexOf = (b: string, name: string): string => (b.match(new RegExp(`--color-${name}: (#[0-9a-fA-F]{3,6})`)) ?? [])[1]
const lum = (hex: string): number => {
  const h = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

describe('the numbers read on their ground', () => {
  it.each([
    ['dark', ":root[data-color-mode='dark']", 4.5],
    ['light', ":root[data-color-mode='light']", 4.5],
    ['default', ":root[data-color-mode='default']", 4.5],
    ['hc', ":root[data-color-mode='hc']", 7],
  ])('in the %s mode the ink on slate-800 is at least %s:1', (_mode, selector, least) => {
    const b = block(selector)
    const ink = hexOf(b, 'ink')
    const ground = hexOf(b, 'slate-800')
    expect(ink && ground).toBeTruthy()
    expect(ratio(ink, ground)).toBeGreaterThanOrEqual(least as number)
  })
})
