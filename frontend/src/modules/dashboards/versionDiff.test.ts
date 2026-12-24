import { describe, expect, it } from 'vitest'

import type { Dashboard } from './model'
import { leaves, shortJSON, versionDiff } from './versionDiff'

// What the history screen lists between a kept version and the current one: every value at its path, the paths one
// document holds and the other does not, the values that differ, at most a page of them with the rest counted.

const current: Dashboard = {
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { id: 'd1', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
  spec: {
    time: { from: 'now-6h', to: 'now' },
    panels: { cpu: { kind: 'timeseries', title: 'CPU' } },
    layout: { items: [{ panel: 'cpu', x: 0, y: 0, w: 12, h: 8 }] },
    variables: [{ name: 'ns', kind: 'custom', options: [{ text: 'a', value: 'a' }] }],
  },
}

describe('the author\'s questions between two versions', () => {
  it('are listed by their place', () => {
    const asked = (questions: string[]): Dashboard => ({ ...current, spec: { ...current.spec, questions } })
    expect(versionDiff(asked(['Is it up?']), asked(['Is it down?', 'Why?'])).rows).toEqual([
      { kind: 'changed', path: 'spec.questions[0]', version: '"Is it up?"', current: '"Is it down?"' },
      { kind: 'added', path: 'spec.questions[1]', current: '"Why?"' },
    ])
  })
})

describe('the values of a document', () => {
  it('are at their paths in its order, an empty object or list whole', () => {
    expect([...leaves({ a: { b: 1, c: [true, { d: null }] }, e: [], f: {} }).entries()]).toEqual([
      ['a.b', 1], ['a.c[0]', true], ['a.c[1].d', null], ['e', []], ['f', {}],
    ])
  })

  it('are written as JSON, a long one cut', () => {
    expect(shortJSON('x')).toBe('"x"')
    expect(shortJSON(undefined)).toBe('null')
    expect(shortJSON('y'.repeat(300))).toHaveLength(120)
    expect(shortJSON('y'.repeat(300)).endsWith('…')).toBe(true)
  })
})

describe('a version against the current one', () => {
  it('differs in nothing when only the id and the version number differ', () => {
    const same = { ...current, metadata: { ...current.metadata, id: '', version: 1 } }
    expect(versionDiff(same, current)).toEqual({ rows: [], total: 0 })
  })

  it("lists what changed, what the version had that is gone, then what was added since, in the version's order", () => {
    const v1: Dashboard = {
      ...current,
      metadata: { ...current.metadata, title: 'Nodes, first', version: 1 },
      spec: {
        ...current.spec,
        panels: { cpu: { kind: 'stat', title: 'CPU', description: 'old' } },
        layout: { items: [{ panel: 'cpu', x: 0, y: 0, w: 12, h: 8 }] },
        variables: [],
      },
    }
    const { rows, total } = versionDiff(v1, current)
    expect(rows.map((r) => [r.kind, r.path, r.version, r.current])).toEqual([
      ['changed', 'metadata.title', '"Nodes, first"', '"Nodes"'],
      ['changed', 'spec.panels.cpu.kind', '"stat"', '"timeseries"'],
      ['removed', 'spec.panels.cpu.description', '"old"', undefined],
      ['added', 'spec.variables[0].name', undefined, '"ns"'],
      ['added', 'spec.variables[0].kind', undefined, '"custom"'],
      ['added', 'spec.variables[0].options[0].text', undefined, '"a"'],
      ['added', 'spec.variables[0].options[0].value', undefined, '"a"'],
    ])
    expect(total).toBe(7)
  })

  it('lists the values under a list that was empty, not its emptiness, and an emptied one the same way', () => {
    const v1 = { ...current, spec: { ...current.spec, variables: [] } }
    expect(versionDiff(v1, current).rows.map((r) => r.kind)).toEqual(['added', 'added', 'added', 'added'])
    expect(versionDiff(current, v1).rows.map((r) => [r.kind, r.path])).toEqual([
      ['removed', 'spec.variables[0].name'], ['removed', 'spec.variables[0].kind'],
      ['removed', 'spec.variables[0].options[0].text'], ['removed', 'spec.variables[0].options[0].value'],
    ])
  })

  it('keeps at most a page of rows and counts every difference', () => {
    const many = (n: number): Dashboard => ({ ...current, spec: { ...current.spec, panels: Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, { kind: 'text', title: `T${i}` }])) } })
    const { rows, total } = versionDiff(many(150), many(0), 200)
    expect(total).toBe(300) // 150 panels of two values each, gone since
    expect(rows).toHaveLength(200)
    expect(rows.every((r) => r.kind === 'removed')).toBe(true)
    expect(versionDiff(many(3), many(3), 2)).toEqual({ rows: [], total: 0 })
  })
})
