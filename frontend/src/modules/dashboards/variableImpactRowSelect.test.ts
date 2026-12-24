import { describe, expect, it } from 'vitest'

import { renameUses, variableUses, type DocParts } from './edit/variableImpact'
import { selectConfigOf } from './panels/dataLinks'

const parts: DocParts = {
  panels: {
    a: { kind: 'table', title: 'Pods', ext: { 'kubeast.rowSelect': { column: 'pod', variable: 'pod' }, keep: 1 } },
    b: { kind: 'table', ext: { 'kubeast.rowSelect': { column: 'ns', variable: 'ns' } } },
  },
  variables: [{ name: 'pod', kind: 'custom' }],
  layout: {},
}

describe('a variable a clicked row sets', () => {
  it('is listed as a use and renamed with the variable, the rest of the panel untouched', () => {
    const uses = variableUses('pod', parts)
    expect(uses.map((u) => [u.key, u.mode])).toEqual([['rowSelect', 'tick']])
    // nothing reads the key in the service, so the dashboard can be saved either way: the rewrite is offered ticked
    const out = renameUses(uses, new Set(uses.map((u) => u.id)), 'pod', 'workload', parts)
    expect(selectConfigOf(out.panels.a, ['workload'])).toEqual({ column: 'pod', variable: 'workload' })
    expect(out.panels.a.ext?.keep).toBe(1)
    expect(out.panels.b).toEqual(parts.panels.b)
  })
})
