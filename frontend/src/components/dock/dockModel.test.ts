import { describe, expect, it } from 'vitest'
import { MAX_TERMINALS, MAX_WINDOWS, closeWindows, emptyDock, minimize, openDetailWindow, openLogsWindow, openWindow, move, placed, restore, setDirty, setTab, setStatus, toggleMaximized, windowTitle, type DockState, type TerminalSpec } from './dockModel'

const shell = (pod: string): TerminalSpec => ({ mode: 'shell', namespace: 'ns', pod, container: 'c', command: '/bin/sh' })
const open = (state: DockState, spec: TerminalSpec, cluster = 'a', selected = cluster) => openWindow(state, spec, cluster, selected)

const isShown = (s: DockState, w: DockState['windows'][number], selected: string) => Object.values(placed(s, selected, false)).includes(w)

describe('the Dock windows', () => {
  it('opens nothing without a cluster, or for a cluster no longer selected', () => {
    expect(open(emptyDock(), shell('p'), '')).toEqual({ state: emptyDock(), refused: 'noCluster' })
    expect(open(emptyDock(), shell('p'), 'a', 'b')).toEqual({ state: emptyDock(), refused: 'clusterChanged' })
  })

  it('brings the same target to the front, and keeps the same name on another cluster apart', () => {
    let s = open(emptyDock(), shell('p')).state
    s = open(s, shell('q')).state
    s = minimize(s, 1)
    const again = open(s, shell('p')).state
    expect(again.windows.map((w) => [w.instance, w.minimized])).toEqual([[1, false], [2, false]])
    expect(again.active).toBe(1)
    expect(open(again, shell('p'), 'b').state.windows).toHaveLength(3)
  })

  it('opens an ended terminal anew in its place', () => {
    let s = open(open(emptyDock(), shell('p')).state, shell('q')).state
    s = setStatus(s, 1, 'ended')
    const again = open(s, shell('p')).state
    expect(again.windows.map((w) => w.instance)).toEqual([3, 2])
    expect(again.windows[0].status).toBe('connecting')
  })

  it('holds three terminals, those of other clusters counted', () => {
    let s = emptyDock()
    for (let i = 0; i < MAX_TERMINALS; i++) s = open(s, shell(`p${i}`), i ? 'a' : 'b').state
    expect(open(s, shell('more'))).toEqual({ state: s, refused: 'tooManyTerminals' })
    // one of those open already is still brought to the front
    expect(open(s, shell('p1')).refused).toBeUndefined()
  })

  it('shows one window, and none of another cluster', () => {
    const s = restore(open(open(emptyDock(), shell('p'), 'a').state, shell('q'), 'b').state, 1)
    expect(s.windows.map((w) => isShown(s, w, 'a'))).toEqual([true, false])
    expect(s.windows.map((w) => isShown(s, w, 'b'))).toEqual([false, false])
    expect(isShown(minimize(s, 1), minimize(s, 1).windows[0], 'a')).toBe(false)
  })

  it('counts log windows against the eight windows and not the three terminals, and refuses one of another cluster', () => {
    const settings = { mode: 'follow' as const, previous: false, lines: 100, since: 0, level: 'all' as const, find: '', stamps: true, wrap: true, json: false, chosen: [], again: 0 }
    const log = (s: DockState, pod: string, cluster = 'a', selected = cluster) => openLogsWindow(s, { namespace: 'ns', pod, container: 'c' }, settings, cluster, selected)
    expect(log(emptyDock(), 'p', '').refused).toBe('noCluster')
    expect(log(emptyDock(), 'p', 'a', 'b').refused).toBe('clusterChanged')
    let s = emptyDock()
    for (let i = 0; i < MAX_TERMINALS; i++) s = open(s, shell(`t${i}`)).state
    for (let i = MAX_TERMINALS; i < MAX_WINDOWS; i++) s = log(s, `p${i}`).state
    expect(s.windows).toHaveLength(MAX_WINDOWS)
    expect(log(s, 'more')).toEqual({ state: s, refused: 'tooMany' })
    // the same log again is brought to the front, and it has no status to set
    const again = log(minimize(s, 4), `p${MAX_TERMINALS}`).state
    expect(again.windows).toHaveLength(MAX_WINDOWS)
    expect(again.active).toBe(4)
    expect(setStatus(again, 4, 'ended')).toBe(again)
    expect(windowTitle(again.windows[3])).toBe(`Logs p${MAX_TERMINALS} / c`)
  })

  it('closes without moving the others', () => {
    const s = open(open(open(emptyDock(), shell('p')).state, shell('q')).state, shell('r')).state
    const left = closeWindows(s, (w) => w.instance === 3)
    expect(left.windows.map((w) => w.instance)).toEqual([1, 2])
    expect(left.active).toBe(2)
    expect(closeWindows(left, () => false)).toBe(left)
  })
})

describe('detail windows', () => {
  const pod = (name: string) => ({ kind: 'Pod', namespace: 'ns', name, param: `Pod/ns/${name}`, api: '' })

  it('counts among the eight, and one object has one window that keeps its tab', () => {
    let s = openDetailWindow(emptyDock(), pod('p0'), 'info', 'a', 'a').state
    s = openDetailWindow(s, pod('p0'), 'yaml', 'a', 'a').state
    expect(s.windows).toHaveLength(1)
    expect(s.windows[0]).toMatchObject({ kind: 'detail', tab: 'info', dirty: false })
    expect(windowTitle(s.windows[0])).toBe('Pod p0')
    for (let i = 1; i < MAX_WINDOWS; i++) s = openDetailWindow(s, pod(`p${i}`), 'info', 'a', 'a').state
    expect(openDetailWindow(s, pod('more'), 'info', 'a', 'a').refused).toBe('tooMany')
    expect(openDetailWindow(emptyDock(), pod('p'), 'info', '', '').refused).toBe('noCluster')
  })

  it('writes the tab and the unsaved mark to detail windows alone, and nothing where nothing changes', () => {
    let s = openDetailWindow(open(emptyDock(), shell('p')).state, pod('p'), 'info', 'a', 'a').state
    expect(setDirty(s, 1, true)).toBe(s)
    expect(setTab(s, 2, 'info')).toBe(s)
    s = setTab(setDirty(s, 2, true), 2, 'yaml')
    expect(s.windows[1]).toMatchObject({ tab: 'yaml', dirty: true })
  })
})

describe('the Split and a maximized window', () => {
  const at = (s: DockState, room = true, cluster = 'a') => {
    const p = placed(s, cluster, room)
    return { dock: p.dock?.instance, split: p.split?.instance, maximized: p.maximized?.instance }
  }
  const three = () => ['p', 'q', 'r'].reduce((s, pod) => openWindow(s, { mode: 'shell', namespace: 'ns', pod, container: 'c', command: 'sh' }, 'a', 'a').state, emptyDock())

  it('draws one window in each place, two at most, without reordering them', () => {
    const s = move(three(), 1, 'split')
    expect(at(s)).toEqual({ dock: 3, split: 1, maximized: undefined })
    expect(s.windows.map((w) => w.instance)).toEqual([1, 2, 3])
    // the place a window left shows the last one there
    expect(at(move(s, 3, 'split'))).toEqual({ dock: 2, split: 3, maximized: undefined })
    expect(at(move(s, 1, 'dock'))).toEqual({ dock: 1, split: undefined, maximized: undefined })
    expect(at(minimize(s, 1))).toEqual({ dock: 3, split: undefined, maximized: undefined })
    expect(at(closeWindows(s, (w) => w.instance === 3))).toEqual({ dock: 2, split: 1, maximized: undefined })
  })

  it('draws the window last brought forward where there is no room, and keeps each place', () => {
    const s = move(three(), 1, 'split')
    expect(at(s, false)).toEqual({ dock: 1, split: undefined, maximized: undefined })
    expect(at(restore(s, 2), false).dock).toBe(2)
    expect(restore(s, 2).windows[0].place).toBe('split')
    // folding it folds the box: the other place's window does not take it
    expect(at(minimize(s, 1), false).dock).toBeUndefined()
    // the one in front is another cluster's: this cluster's own still shows
    const other = openWindow(s, { mode: 'shell', namespace: 'ns', pod: 'z', container: 'c', command: 'sh' }, 'b', 'b').state
    expect(at(other, false).dock).toBeDefined()
  })

  it('draws a maximized window alone, until another is brought forward or it is folded', () => {
    const s = toggleMaximized(move(three(), 1, 'split'), 1)
    expect(at(s)).toEqual({ dock: undefined, split: undefined, maximized: 1 })
    expect(at(toggleMaximized(s, 1))).toEqual({ dock: 3, split: 1, maximized: undefined })
    expect(restore(s, 2).maximized).toBeUndefined()
    expect(restore(s, 1).maximized).toBe(1)
    expect(minimize(s, 1).maximized).toBeUndefined()
    expect(closeWindows(s, (w) => w.instance === 1).maximized).toBeUndefined()
    // another cluster's maximized window covers nothing
    expect(at(s, true, 'b')).toEqual({ dock: undefined, split: undefined, maximized: undefined })
  })

  it('opens a window again in the place its ended one had', () => {
    const ended = setStatus(move(three(), 1, 'split'), 1, 'ended')
    const again = openWindow(ended, { mode: 'shell', namespace: 'ns', pod: 'p', container: 'c', command: 'sh' }, 'a', 'a').state
    expect(again.windows[0].place).toBe('split')
    expect(at(again).split).toBe(again.windows[0].instance)
  })
})
