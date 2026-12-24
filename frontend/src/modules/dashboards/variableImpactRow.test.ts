import { describe, expect, it } from 'vitest'

import { renameUses, variableUses, withRowVariables, type DocParts } from './edit/variableImpact'
import type { Variable } from './model'

// The impact window of a row's own variables lists what reads the name, and leaves the variable itself out.

const inner: Variable = { name: 'inner', kind: 'custom', regex: '/$inner-.*/' }
const sibling: Variable = { name: 'sibling', kind: 'query', query: { fn: 'label_values', expr: 'up{x="$inner"}' } }
const parts: DocParts = {
  panels: {
    a: { kind: 'timeseries', title: 'A', queries: [{ refId: 'A', expr: 'up{i="$inner"}' }], repeat: { variable: 'inner' } },
  },
  variables: [{ name: 'top', kind: 'custom' }],
  layout: { rows: [{ title: 'R1', y: 0, variables: [inner, sibling] }, { title: 'R2', y: 5, variables: [{ name: 'inner', kind: 'custom' }] }] },
}

describe('the uses of a row variable', () => {
  it('are the panel reads, the repeat and the row neighbours, not the variable itself', () => {
    const ids = variableUses('inner', parts, { row: 0, index: 0 }).map((u) => u.id)
    expect(ids).toEqual(['q:a:0:expr', 'r:a', 'sv:0:1:expr'])
  })
  it('would list the variable itself if it were not named as the one edited', () => {
    expect(variableUses('inner', parts).map((u) => u.id)).toContain('sv:0:0:regex')
  })
  it('are written into the row list first, so the rename rewrites the right row', () => {
    const swapped = [{ ...inner, name: 'renamed' }, sibling]
    const uses = variableUses('inner', parts, { row: 0, index: 0 })
    const out = renameUses(uses, new Set(uses.map((u) => u.id)), 'inner', 'renamed', { ...parts, layout: withRowVariables(parts.layout, 0, swapped) })
    expect(out.layout.rows?.[0].variables?.map((v) => v.name)).toEqual(['renamed', 'sibling'])
    expect(out.layout.rows?.[0].variables?.[1].query?.expr).toBe('up{x="$renamed"}')
    expect(out.layout.rows?.[1].variables?.[0].name).toBe('inner')
    expect(out.panels.a.repeat?.variable).toBe('renamed')
    expect(out.panels.a.queries?.[0].expr).toBe('up{i="$renamed"}')
  })
})
