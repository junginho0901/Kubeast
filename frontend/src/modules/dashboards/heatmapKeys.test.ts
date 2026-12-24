import { afterEach, describe, expect, it, vi } from 'vitest'

// The heatmap without a pointer: the arrows move a cell, Enter opens its menu, Shift with the arrows chooses an area.

const menu = vi.hoisted(() => ({ show: vi.fn(), up: null as string | null }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('./panels/useClickMenu', () => ({ useClickMenu: () => ({ show: menu.show, menu: menu.up }) }))
vi.mock('./panels/useSharedCursor', () => ({ useSharedCursor: () => ({ frac: null, publish: () => undefined }), fractionOf: () => 0, secOf: () => 0 }))

import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import HeatmapPanel from './panels/HeatmapPanel'
import { cellKey } from './panels/heatmapSelect'

afterEach(() => {
  fakeUnmount()
  menu.show.mockReset()
  menu.up = null
  vi.unstubAllGlobals()
})

type El = { type: unknown; props: Record<string, any> }

describe('the cell the keys stand on', () => {
  it('moves by the arrows and ends, never past the grid', () => {
    expect(cellKey('ArrowUp', { c: 0, r: 0 }, 3, 2)).toEqual({ c: 0, r: 1 })
    expect(cellKey('ArrowUp', { c: 0, r: 1 }, 3, 2)).toEqual({ c: 0, r: 1 })
    expect(cellKey('ArrowLeft', { c: 0, r: 0 }, 3, 2)).toEqual({ c: 0, r: 0 })
    expect(cellKey('End', { c: 0, r: 1 }, 3, 2)).toEqual({ c: 2, r: 1 })
    expect(cellKey('Home', { c: 2, r: 1 }, 3, 2)).toEqual({ c: 0, r: 1 })
    expect(cellKey('a', { c: 0, r: 0 }, 3, 2)).toBeNull()
  })
})

describe('the heatmap by keyboard', () => {
  const frame = (name: string) => ({ refId: 'A', name, labels: { pod: name }, times: [60, 120, 180], values: [1, 2, 3] })
  const result = { frames: [frame('a'), frame('b')], moreSeries: 0, logs: [], logsTruncated: false }

  // the panel hands its body to a second component where the dashboard gave no environment
  function draw() {
    const outer = fakeRender(() => HeatmapPanel({ panel: { kind: 'heatmap' }, title: '', result, fromMs: 0, toMs: 240_000, cluster: 'kind-a' })) as unknown as El
    return () => fakeRender(() => (outer.type as (p: unknown) => unknown)(outer.props))
  }
  const find = (tree: unknown, id: string) => (elementsOf(tree, (p) => p['data-testid'] === id) as El[])[0]
  const own = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 200 }) }
  const press = (tree: unknown, key: string, extra: object = {}) => {
    const stop = vi.fn()
    find(tree, 'heatmap-area').props.onKeyDown({ key, target: own, currentTarget: own, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault: stop, stopPropagation: () => undefined, ...extra })
    return stop
  }
  const said = (tree: unknown) => String(find(tree, 'heatmap-said').props.children)

  it('is a Tab stop with a name, shows its cell on the first press and opens the menu of the cell moved to', () => {
    const body = draw()
    let tree = body()
    expect(find(tree, 'heatmap-area').props.tabIndex).toBe(0)
    expect(find(tree, 'heatmap-area').props['aria-label']).toBe('dashboards.chart.heatmapKeys')
    expect(said(tree)).toBe('')
    press(tree, 'ArrowLeft')
    tree = body()
    expect(find(tree, 'heatmap-cursor')).toBeTruthy()
    expect(said(tree)).toContain('3')
    press(tree, 'ArrowLeft')
    tree = body()
    expect(said(tree)).toContain('2')
    expect(menu.show).not.toHaveBeenCalled()
    press(tree, 'Enter')
    expect(menu.show).toHaveBeenCalledTimes(1)
    expect(menu.show.mock.calls[0][2]).toContain('2')
  })

  it('chooses an area with Shift and clears it with Escape', () => {
    const body = draw()
    press(body(), 'ArrowDown')
    press(body(), 'ArrowLeft', { shiftKey: true })
    let tree = body()
    expect(find(tree, 'heatmap-selection')).toBeTruthy()
    press(tree, 'Escape')
    tree = body()
    expect(find(tree, 'heatmap-selection')).toBeUndefined()
    expect(find(tree, 'heatmap-cursor')).toBeUndefined()
  })

  it('says nothing new when the answer is read again, and lets the cell go when the focus leaves', () => {
    const data = { ...result }
    const outer = fakeRender(() => HeatmapPanel({ panel: { kind: 'heatmap' }, title: '', result: data, fromMs: 0, toMs: 240_000, cluster: 'kind-a' })) as unknown as El
    const body = () => fakeRender(() => (outer.type as (p: unknown) => unknown)({ ...outer.props, result: data }))
    press(body(), 'ArrowLeft')
    const before = said(body())
    data.frames = [frame('a'), frame('b')].map((f) => ({ ...f, values: [7, 8, 9] }))
    expect(said(body())).toBe(before)
    find(body(), 'heatmap-area').props.onBlur({ relatedTarget: null })
    expect(find(body(), 'heatmap-cursor')).toBeUndefined()
    expect(said(body())).toBe('')
  })

  it('keeps the cell while the focus is in its menu', () => {
    const body = draw()
    press(body(), 'ArrowLeft')
    find(body(), 'heatmap-area').props.onBlur({ relatedTarget: { closest: (q: string) => (q === '[role="menu"]' ? {} : null) } })
    expect(find(body(), 'heatmap-cursor')).toBeTruthy()
  })

  it('lets the cell go when its menu closes and the focus did not come back', () => {
    vi.stubGlobal('document', { activeElement: null })
    const body = draw()
    press(body(), 'ArrowLeft')
    find(body(), 'heatmap-area').props.ref.current = {}
    menu.up = 'open'
    expect(find(body(), 'heatmap-cursor')).toBeTruthy()
    menu.up = null
    expect(find(body(), 'heatmap-cursor')).toBeUndefined()
  })

  it('writes the area chosen so far when the focus leaves with Shift still down', () => {
    const set = vi.fn()
    const outer = fakeRender(() => HeatmapPanel({ panel: { kind: 'heatmap' }, title: '', result, fromMs: 0, toMs: 240_000, cluster: 'kind-a', area: { value: null, set } })) as unknown as El
    const body = () => fakeRender(() => (outer.type as (p: unknown) => unknown)(outer.props))
    press(body(), 'ArrowLeft')
    press(body(), 'ArrowLeft', { shiftKey: true })
    expect(set).not.toHaveBeenCalled()
    find(body(), 'heatmap-area').props.onBlur({ relatedTarget: null })
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('shows the keys to whoever sees the screen only when the focus came by keyboard', () => {
    const body = draw()
    find(body(), 'heatmap-area').props.onFocus({ currentTarget: { matches: () => false } })
    expect(find(body(), 'heatmap-key-hint')).toBeUndefined()
    find(body(), 'heatmap-area').props.onFocus({ currentTarget: { matches: () => true } })
    expect(find(body(), 'heatmap-key-hint')).toBeTruthy()
  })

  it('writes an area chosen with Shift once, when Shift is let go', () => {
    const set = vi.fn()
    const outer = fakeRender(() => HeatmapPanel({ panel: { kind: 'heatmap' }, title: '', result, fromMs: 0, toMs: 240_000, cluster: 'kind-a', area: { value: null, set } })) as unknown as El
    const body = () => fakeRender(() => (outer.type as (p: unknown) => unknown)(outer.props))
    press(body(), 'ArrowLeft')
    press(body(), 'ArrowLeft', { shiftKey: true })
    press(body(), 'ArrowUp', { shiftKey: true })
    expect(set).not.toHaveBeenCalled()
    find(body(), 'heatmap-area').props.onKeyUp({ key: 'Shift' })
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('takes the focus back to the cells when the bar of the chosen area is closed', () => {
    const body = draw()
    press(body(), 'ArrowLeft')
    press(body(), 'ArrowLeft', { shiftKey: true })
    find(body(), 'heatmap-area').props.onKeyUp({ key: 'Shift' })
    const tree = body()
    const area = find(tree, 'heatmap-area')
    const focus = vi.fn()
    area.props.ref.current = { focus }
    const bar = (elementsOf(tree, (p) => typeof p.onClose === 'function') as El[])[0]
    bar.props.onClose()
    expect(focus).toHaveBeenCalledTimes(1)
  })

  it('leaves a key from something drawn over it alone', () => {
    const body = draw()
    const stop = press(body(), 'ArrowLeft', { target: {} })
    expect(stop).not.toHaveBeenCalled()
    expect(said(body())).toBe('')
  })
})
