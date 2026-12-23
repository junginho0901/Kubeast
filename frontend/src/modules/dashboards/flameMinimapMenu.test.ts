import { afterEach, describe, expect, it, vi } from 'vitest'

import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { Frame } from './queries'
import type { PanelResult } from './panels/common'
import type { Panel } from './model'
import type { TraceSpan } from './traces/traceModel'

// PX-G1: the flame graph's minimap, the Shift+click menu of a frame and the basis of its shares, in the panel, the trace
// and the profile (the same behaviour in all three), run through the repository's hook stand-ins.

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => `${key}|${JSON.stringify(o ?? {})}` }),
}))

import FlameGraphPanel from './panels/FlameGraphPanel'
import TraceFlame from './traces/TraceFlame'
import FlameView from './profiles/FlameView'
import { FlameBasisButton, FlameMenu, FlameMinimap } from './panels/flame/FlameParts'
import { buildTree } from './panels/flame/model'
import type { Diff } from './profiles/model'

afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

type El = { type: unknown; props: Record<string, any> }
const find = (tree: unknown, match: (p: Record<string, any>, type: unknown) => boolean): El[] => elementsOf(tree, match) as El[]
const rectNamed = (tree: unknown, testId: string, name: string) => find(tree, (p) => p['data-testid'] === testId && String(p['aria-label']).includes(`"name":"${name}"`))[0]
const share = (el: El) => /"share":"([^"]*)"/.exec(String(el.props['aria-label']))?.[1]
const keyEvent = (key: string) => ({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() })
const click = (el: El, shiftKey = false) => el.props.onClick({ shiftKey })
const press = (el: El, key: string, shiftKey = false) => el.props.onKeyDown({ key, shiftKey, preventDefault: () => undefined })

const frame = (name: string, v: number): Frame => ({ refId: 'A', name, labels: {}, times: [1], values: [v] })
const stacks = [frame('main;a;x', 6), frame('main;a', 2), frame('main;b', 4)]
const panel: Panel = { kind: 'flamegraph' }
const render = (frames: Frame[]) => {
  const result: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
  return fakeRender(() => FlameGraphPanel({ panel, title: '', result, fromMs: 0, toMs: 1000, tableView: false }))
}
const minimap = (tree: unknown) => find(tree, (_p, type) => type === FlameMinimap)
const menus = (tree: unknown) => find(tree, (_p, type) => type === FlameMenu)
const basisButtons = (tree: unknown) => find(tree, (_p, type) => type === FlameBasisButton)

describe('the flame graph panel', () => {
  it('opens the frame menu on a click and on Enter without zooming, and zooms on Shift+click', () => {
    let tree = render(stacks)
    expect(minimap(tree)).toHaveLength(0)
    click(rectNamed(tree, 'flame-rect', 'a'))
    tree = render(stacks)
    expect(menus(tree)).toHaveLength(1)
    expect(menus(tree)[0].props.path).toEqual(['main', 'a'])
    expect(minimap(tree)).toHaveLength(0)
    menus(tree)[0].props.onClose()
    tree = render(stacks)
    expect(menus(tree)).toHaveLength(0)
    press(rectNamed(tree, 'flame-rect', 'b'), 'Enter')
    tree = render(stacks)
    expect(menus(tree)[0].props.path).toEqual(['main', 'b'])
    expect(minimap(tree)).toHaveLength(0)
    press(rectNamed(tree, 'flame-rect', 'a'), 'Enter', true)
    tree = render(stacks)
    expect(minimap(tree)).toHaveLength(1)
    expect(find(tree, (p) => p['data-testid'] === 'flame-top')[0].props.children).toContain('"name":"a"')
  })

  it('shows the minimap and the basis button only while a frame is shown, and a click on the minimap shows that frame', () => {
    let tree = render(stacks)
    expect(basisButtons(tree)).toHaveLength(0)
    click(rectNamed(tree, 'flame-rect', 'a'), true)
    tree = render(stacks)
    expect(minimap(tree)[0].props.focus).toEqual(['main', 'a'])
    expect(basisButtons(tree)).toHaveLength(1)
    minimap(tree)[0].props.onFocus(['main', 'b'])
    tree = render(stacks)
    expect(minimap(tree)[0].props.focus).toEqual(['main', 'b'])
  })

  it('takes the shares of the whole graph, or of the shown frame once the basis is turned', () => {
    let tree = render(stacks)
    click(rectNamed(tree, 'flame-rect', 'a'), true)
    tree = render(stacks)
    expect(share(rectNamed(tree, 'flame-rect', 'a'))).toBe('66.7%')
    basisButtons(tree)[0].props.onChange('view')
    tree = render(stacks)
    expect(share(rectNamed(tree, 'flame-rect', 'a'))).toBe('100.0%')
    expect(share(rectNamed(tree, 'flame-rect', 'x'))).toBe('75.0%')
  })

  it('drops the minimap and the basis button when the frame that was shown is gone after a refresh', () => {
    let tree = render(stacks)
    click(rectNamed(tree, 'flame-rect', 'a'), true)
    tree = render(stacks)
    expect(minimap(tree)).toHaveLength(1)
    tree = render([frame('main;b', 4), frame('other', 1), frame('main;c', 1)].map((f, i) => (i === 1 ? frame('other;z', 1) : f)))
    expect(minimap(tree)).toHaveLength(0)
    expect(basisButtons(tree)).toHaveLength(0)
  })
})

describe('the frame menu', () => {
  it('copies the name or the stack as a panel reads it, and offers the sandwich only where there is one', () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const onClose = vi.fn()
    const onSandwich = vi.fn()
    const tree = FlameMenu({ name: 'x', path: ['main', 'a', 'x'], onClose, onSandwich })
    const byId = (id: string) => find(tree, (p) => p['data-testid'] === id)[0]
    byId('flame-menu-copy-stack').props.onClick()
    byId('flame-menu-copy-name').props.onClick()
    expect(writeText.mock.calls).toEqual([['main;a;x'], ['x']])
    byId('flame-menu-sandwich').props.onClick()
    expect(onSandwich).toHaveBeenCalledWith('x')
    expect(onClose).toHaveBeenCalledTimes(3)
    expect(find(FlameMenu({ name: 'x', path: ['x'], onClose }), (p) => p['data-testid'] === 'flame-menu-sandwich')).toHaveLength(0)
  })
})

describe('the frame menu keys', () => {
  it('closes on Escape and leaves other keys alone', () => {
    const onClose = vi.fn()
    const menu = fakeRender(() => FlameMenu({ name: 'x', path: ['x'], onClose }))
    const root = find(menu, (p) => p.role === 'menu')[0]
    const other = keyEvent('a')
    root.props.onKeyDown(other)
    expect(onClose).not.toHaveBeenCalled()
    const esc = keyEvent('Escape')
    root.props.onKeyDown(esc)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(esc.preventDefault).toHaveBeenCalled()
  })
})

describe('the trace flame graph', () => {
  const spans: TraceSpan[] = [
    { spanId: '1', service: 'web', name: 'GET', start: '2026-01-01T00:00:00Z', durationMs: 10 },
    { spanId: '2', parentSpanId: '1', service: 'db', name: 'q', start: '2026-01-01T00:00:00Z', durationMs: 6 },
  ]
  it('does the same as the panel: click opens the menu, Shift+click zooms with a minimap', () => {
    let tree = fakeRender(() => TraceFlame({ spans }))
    const rects = () => find(tree, (p) => p['data-testid'] === 'trace-flame-rect')
    expect(find(tree, (_p, type) => type === FlameMinimap)).toHaveLength(0)
    click(rects()[0])
    tree = fakeRender(() => TraceFlame({ spans }))
    expect(find(tree, (_p, type) => type === FlameMenu)).toHaveLength(1)
    expect(find(tree, (_p, type) => type === FlameMenu)[0].props.onFocus).toBeTypeOf('function')
    expect(find(tree, (_p, type) => type === FlameMinimap)).toHaveLength(0)
    click(rects()[1], true)
    tree = fakeRender(() => TraceFlame({ spans }))
    expect(find(tree, (_p, type) => type === FlameMinimap)).toHaveLength(1)
    expect(find(tree, (_p, type) => type === FlameBasisButton)).toHaveLength(1)
  })
  it('opens the menu on Enter and zooms on Shift+Enter, goes to a frame from the minimap, turns the basis, and drops both when the frame is gone', () => {
    const render = (s: TraceSpan[]) => fakeRender(() => TraceFlame({ spans: s }))
    const rect = (t: unknown, i: number) => find(t, (p) => p['data-testid'] === 'trace-flame-rect')[i]
    let tree = render(spans)
    press(rect(tree, 1), 'Enter')
    tree = render(spans)
    expect(menus(tree)).toHaveLength(1)
    expect(find(tree, (_p, type) => type === FlameMinimap)).toHaveLength(0)
    menus(tree)[0].props.onClose()
    press(rect(tree, 2), 'Enter', true)
    tree = render(spans)
    expect(find(tree, (_p, type) => type === FlameMinimap)).toHaveLength(1)
    expect(menus(tree)).toHaveLength(0)
    expect(share(rect(tree, 0))).toBe('60.0%')
    basisButtons(tree)[0].props.onChange('view')
    tree = render(spans)
    expect(share(rect(tree, 0))).toBe('100.0%')
    find(tree, (_p, type) => type === FlameMinimap)[0].props.onFocus(['web: GET'])
    tree = render(spans)
    expect(find(tree, (_p, type) => type === FlameMinimap)[0].props.focus).toEqual(['web: GET'])
    find(tree, (_p, type) => type === FlameMinimap)[0].props.onFocus(['web: GET', 'db: q'])
    tree = render([spans[0], { ...spans[1], service: 'cache', name: 'get' }])
    expect(find(tree, (_p, type) => type === FlameMinimap)).toHaveLength(0)
    expect(basisButtons(tree)).toHaveLength(0)
  })
  it('has no stack to copy for the top bar', () => {
    const tree = fakeRender(() => TraceFlame({ spans }))
    click(find(tree, (p) => p['data-testid'] === 'trace-flame-rect')[0])
    const out = fakeRender(() => TraceFlame({ spans }))
    expect(menus(out)[0].props.path).toEqual([])
    expect(find(FlameMenu({ name: 'trace', path: [], onClose: () => undefined }), (p) => p['data-testid'] === 'flame-menu-copy-stack')).toHaveLength(0)
  })
})

describe('the profile flame graph', () => {
  const tree = buildTree([{ path: ['main', 'a'], weight: 3 }, { path: ['main', 'b'], weight: 1 }])
  const draw = (extra: { diff?: Diff | null; onPick?: (name: string) => void } = {}) =>
    fakeRender(() => FlameView({ tree, search: '', valueMode: 'total', ...extra }))
  it('opens the menu with the sandwich of the screen on a click', () => {
    const onPick = vi.fn()
    let out = draw({ onPick })
    click(find(out, (p) => p['data-testid'] === 'profile-flame-rect')[2])
    out = draw({ onPick })
    const menu = find(out, (_p, type) => type === FlameMenu)[0]
    expect(menu.props.onSandwich).toBe(onPick)
    expect(find(out, (_p, type) => type === FlameMinimap)).toHaveLength(0)
  })
  it('opens the menu on Enter, goes to a frame from the minimap and turns the basis of the shares', () => {
    const onPick = vi.fn()
    const rect = (o: unknown, i: number) => find(o, (p) => p['data-testid'] === 'profile-flame-rect')[i]
    let out = draw({ onPick })
    press(rect(out, 2), 'Enter')
    out = draw({ onPick })
    expect(find(out, (_p, type) => type === FlameMenu)).toHaveLength(1)
    expect(find(out, (_p, type) => type === FlameMinimap)).toHaveLength(0)
    find(out, (_p, type) => type === FlameMenu)[0].props.onClose()
    click(rect(out, 2), true)
    out = draw({ onPick })
    const before = share(rect(out, 0))
    find(out, (_p, type) => type === FlameBasisButton)[0].props.onChange('view')
    out = draw({ onPick })
    expect(share(rect(out, 0))).not.toBe(before)
    expect(share(rect(out, 0))).toMatch(/^100/)
    find(out, (_p, type) => type === FlameMinimap)[0].props.onFocus(['main', 'b'])
    out = draw({ onPick })
    expect(find(out, (_p, type) => type === FlameMinimap)[0].props.focus).toEqual(['main', 'b'])
  })
  it('hides the basis button in a comparison and while the whole graph is shown', () => {
    let out = draw()
    expect(find(out, (_p, type) => type === FlameBasisButton)).toHaveLength(0)
    click(find(out, (p) => p['data-testid'] === 'profile-flame-rect')[1], true)
    out = draw()
    expect(find(out, (_p, type) => type === FlameBasisButton)).toHaveLength(1)
    const diff = { tree, delta: new Map(), shares: new Map(), max: 1 } as Diff
    expect(find(draw({ diff }), (_p, type) => type === FlameBasisButton)).toHaveLength(0)
  })
})
