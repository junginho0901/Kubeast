import { describe, expect, it } from 'vitest'

import { renameUses, reservedVariableName, variableUses, type DocParts } from './edit/variableImpact'

const parts: DocParts = {
  panels: {
    a: {
      kind: 'table',
      fieldDefaults: { links: [{ title: 'Pod $pod', url: '/d/x?var-pod=$pod' }, { title: 'Home', url: '/' }] },
      overrides: [{ matcher: { kind: 'byName', value: 'x' }, set: { links: [{ title: 'Other', url: '/d/y?var-pod=${pod}' }] } }],
    },
  },
  variables: [{ name: 'pod', kind: 'custom' }],
  layout: {},
}

describe('data links of a panel', () => {
  it('are listed from the field defaults and from the overrides', () => {
    expect(variableUses('pod', parts).map((u) => u.id)).toEqual(['pl:a:f:0:title', 'pl:a:f:0:url', 'pl:a:o0:0:url'])
  })
  it('are rewritten when ticked, and the input stays as it was', () => {
    const uses = variableUses('pod', parts)
    const before = JSON.stringify(parts)
    const out = renameUses(uses, new Set(['pl:a:f:0:url', 'pl:a:o0:0:url']), 'pod', 'workload', parts)
    expect(out.panels.a.fieldDefaults?.links?.[0]).toEqual({ title: 'Pod $pod', url: '/d/x?var-pod=$workload' })
    expect(out.panels.a.fieldDefaults?.links?.[1]).toEqual({ title: 'Home', url: '/' })
    expect((out.panels.a.overrides?.[0].set.links as Array<{ url: string }>)[0].url).toBe('/d/y?var-pod=${workload}')
    expect(JSON.stringify(parts)).toBe(before)
  })
})

describe('a variable name starting with two underscores', () => {
  it('is refused for a new name and allowed for the name a stored variable already has', () => {
    expect(reservedVariableName('__x')).toBe(true)
    expect(reservedVariableName('__x', 'pod')).toBe(true)
    expect(reservedVariableName('__x', '__x')).toBe(false)
    expect(reservedVariableName('x__')).toBe(false)
    expect(reservedVariableName('pod', 'pod')).toBe(false)
  })
})
