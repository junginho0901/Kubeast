import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { nodeAt } from '../panels/flame/model'
import { LABEL_DEBOUNCE_MS, LABEL_STALE_MS } from './ProfilesView'
import {
  diffStep, diffTrees, functionRows, groupOf, groupTree, invertTree, labelDraft, labelPairs, priorRange, sandwichOf, treeOfRender, unitText, TREE_NODES_MAX,
} from './model'

// total 100: main.a (60, self 10) over main.c (50); main.b (40, self 40)
const names = ['total', 'main.a', 'main.b', 'main.c']
const levels = [[0, 100, 0, 0], [0, 60, 10, 1, 0, 40, 40, 2], [0, 50, 50, 3]]

describe('treeOfRender', () => {
  it('reads the four-number bars into a tree', () => {
    const t = treeOfRender({ names, levels })!
    expect(t.total).toBe(100)
    expect(t.children.map((c) => [c.name, c.total, c.self])).toEqual([['main.a', 60, 10], ['main.b', 40, 40]])
    expect(nodeAt(t, ['main.a', 'main.c'])?.self).toBe(50)
  })
  it('is null without a bar and drops a bar under no bar above', () => {
    expect(treeOfRender({ names, levels: [] })).toBeNull()
    const t = treeOfRender({ names, levels: [[0, 10, 0, 0], [20, 5, 5, 1]] })!
    expect(t.children).toHaveLength(0)
  })
  it('puts a later bar of a level after the one before it', () => {
    const t = treeOfRender({ names, levels: [[0, 100, 0, 0], [10, 30, 30, 1, 20, 40, 40, 2]] })!
    expect(t.children.map((c) => c.name).sort()).toEqual(['main.a', 'main.b'])
  })
})

describe('functions, flip, group', () => {
  const tree = treeOfRender({ names, levels })!
  it('lists functions by self, a recursion once', () => {
    const { rows } = functionRows(tree)
    expect(rows[0]).toMatchObject({ name: 'main.c', self: 50, total: 50 })
    const rec = treeOfRender({ names: ['t', 'f'], levels: [[0, 10, 0, 0], [0, 10, 2, 1], [0, 8, 8, 1]] })!
    expect(functionRows(rec).rows.find((r) => r.name === 'f')).toMatchObject({ self: 10, total: 10 })
  })
  it('turns the tree over: the function holding the time first, its callers under it', () => {
    const inv = invertTree(tree)
    expect(inv.children[0].name).toBe('main.c')
    expect(inv.children[0].children[0].name).toBe('main.a')
    expect(inv.total).toBe(100)
  })
  it('groups runs of one package into one frame', () => {
    expect(groupOf('net/http.(*conn).serve')).toBe('net/http')
    expect(groupOf('java.util.HashMap.get')).toBe('java.util.HashMap')
    expect(groupOf('main')).toBe('main')
    const g = groupTree(tree)
    expect(g.children.map((c) => [c.name, c.total])).toEqual([['main', 100]])
  })
})

describe('sandwich', () => {
  const tree = treeOfRender({ names: ['t', 'x', 'y', 'f', 'z'], levels: [[0, 100, 0, 0], [0, 60, 0, 1, 0, 40, 0, 2], [0, 60, 10, 3, 0, 40, 20, 3], [0, 50, 50, 4, 0, 20, 20, 4]] })!
  it('puts the callers above the function and the callees below, over every place it stands', () => {
    const s = sandwichOf(tree, 'f')!
    expect(s.total).toBe(100)
    expect(s.self).toBe(30)
    expect(s.callers.children.map((c) => [c.name, c.total])).toEqual([['x', 60], ['y', 40]])
    expect(s.callees.children.map((c) => [c.name, c.total])).toEqual([['z', 70]])
  })
  it('is null for a function the tree does not hold', () => {
    expect(sandwichOf(tree, 'nope')).toBeNull()
  })
})

describe('diff', () => {
  const a = treeOfRender({ names, levels })!
  const b = treeOfRender({ names, levels: [[0, 200, 0, 0], [0, 60, 10, 1, 0, 140, 140, 2]] })!
  it('compares shares of each range, not totals', () => {
    const d = diffTrees(a, b)
    const byName = (n: string) => [...d.delta.entries()].find(([k]) => k.name === n)![1]
    expect(byName('main.b')).toBeCloseTo(0.7 - 0.4)
    expect(byName('main.a')).toBeCloseTo(0.3 - 0.6)
    expect(d.max).toBeGreaterThan(0.29)
    expect(d.tree.children[0].name).toBe('main.b')
  })
  it('colours in four steps and leaves a tiny change plain', () => {
    expect(diffStep(0, 0.3)).toEqual({ dir: 'same', step: 0 })
    expect(diffStep(0.0005, 0.3).dir).toBe('same')
    expect(diffStep(0.3, 0.3)).toEqual({ dir: 'up', step: 4 })
    expect(diffStep(-0.1, 0.3)).toEqual({ dir: 'down', step: 2 })
  })
})

describe('helpers', () => {
  it('says units', () => {
    expect(unitText(1_500_000_000, 'nanoseconds')).toBe('1.50 s')
    expect(unitText(2048, 'bytes')).toBe('2.0 KiB')
    expect(unitText(7, 'samples')).toBe('7')
  })
  it('reads the label box', () => {
    expect(labelDraft('pod')).toEqual({ name: 'pod', value: null })
    expect(labelDraft('pod=web')).toEqual({ name: 'pod', value: 'web' })
    expect(labelPairs('a=1, b=2\na=1\nbad')).toEqual({ ok: ['a=1', 'b=2'], bad: ['bad'] })
  })
  it('names the range before one', () => {
    expect(priorRange(1000, 3000)).toEqual({ fromMs: -1000, toMs: 1000 })
  })
  it('waits 250 ms after the last key and keeps the lists a minute', () => {
    expect(LABEL_DEBOUNCE_MS).toBe(250)
    expect(LABEL_STALE_MS).toBe(60_000)
  })
})

describe('wiring', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), 'src', 'modules', 'dashboards', p), 'utf8')
  it('reads nothing but the type list until a run, and the second range only when comparing', () => {
    const v = read('profiles/ProfilesView.tsx')
    expect(v).toContain('enabled: !!cluster && !!applied,')
    expect(v).toContain('enabled: !!cluster && !!applied?.b,')
    expect(v).toContain('enabled: completionOn && !completingValue && !!chosenType,')
    expect(v).toContain('useDebounced(labelText, LABEL_DEBOUNCE_MS)')
  })
  it('opens ProfilesView from the Profiles screen only with a source', () => {
    const s = read('signals/SignalScreen.tsx')
    expect(s.indexOf('!signalOn(sources, screen)')).toBeLessThan(s.indexOf("<ProfilesView />"))
  })
})

describe('a tree past the node limit', () => {
  it('says it was cut, and a whole one does not', () => {
    const wide = [[0, TREE_NODES_MAX + 1, 0, 0], Array.from({ length: TREE_NODES_MAX + 1 }, () => [0, 1, 1, 1]).flat()]
    let cut = 0
    treeOfRender({ names, levels: wide }, () => { cut++ })
    expect(cut).toBe(1)
    treeOfRender({ names, levels }, () => { cut++ })
    expect(cut).toBe(1)
  })
})
