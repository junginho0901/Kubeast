import { describe, expect, it } from 'vitest'
import { MAX_TERMINALS, MAX_WINDOWS, closeWindows, emptyDock, isShown, minimize, openDetailWindow, openLogsWindow, openWindow, restore, setDirty, setTab, setStatus, windowTitle, type DockState, type TerminalSpec } from './dockModel'

const shell = (pod: string): TerminalSpec => ({ mode: 'shell', namespace: 'ns', pod, container: 'c', command: '/bin/sh' })
const open = (state: DockState, spec: TerminalSpec, cluster = 'a', selected = cluster) => openWindow(state, spec, cluster, selected)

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
