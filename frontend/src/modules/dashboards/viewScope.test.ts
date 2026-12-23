import { describe, expect, it } from 'vitest'

import { ADHOC_EXCLUDE_KEY } from './adhoc'
import type { Panel } from './model'
import { adhocOfPanel, adhocTargets, chainedNames, unusedVariables } from './viewScope'

const f = [{ key: 'pod', operator: '=', value: 'a' }]
const prom = { store: 'prometheus' }
const panels = {
  plain: { kind: 'timeseries', queries: [prom] },
  left: { kind: 'timeseries', ext: { [ADHOC_EXCLUDE_KEY]: true }, queries: [prom] },
  traces: { kind: 'traces', queries: [{ store: 'tempo' }] },
} as unknown as Record<string, Panel>

describe('which panels the ad hoc filters go into', () => {
  it('counts a panel the viewer left out as one the filters do not reach', () => {
    expect(adhocTargets(panels, {})).toEqual(['plain'])
    expect(adhocTargets(panels, { plain: true })).toEqual([])
  })

  it('gives a panel the filters its reads carry: none when the viewer or the dashboard leaves it out', () => {
    expect(adhocOfPanel(panels, 'plain', f, {})).toBe(f)
    expect(adhocOfPanel(panels, 'plain', f, { plain: true })).toEqual([])
    expect(adhocOfPanel(panels, 'left', f, {})).toEqual([])
  })
})

describe('the variables the bar folds away', () => {
  const shown = [{ name: 'a' }, { name: 'b' }, { name: 'c' }]
  const usage = { a: [], b: [], c: ['cpu'] }

  it('folds a variable no panel uses, but not one another variable is built on', () => {
    expect(unusedVariables(shown, usage, ['b'], true).map((v) => v.name)).toEqual(['a'])
    expect(unusedVariables(shown, usage, [], true).map((v) => v.name)).toEqual(['a', 'b'])
  })

  it('folds nothing while the dashboard is edited', () => {
    expect(unusedVariables(shown, usage, [], false)).toEqual([])
  })

  it('finds the variables another variable or a row variable is built on', () => {
    const defs = [{ name: 'ns', query: 'x' }, { name: 'pod', query: 'up{namespace="$ns"}' }]
    const rows = [{ name: 'node', query: 'y{pod="${pod}"}' }]
    expect(chainedNames(['ns', 'pod', 'node'], defs, rows)).toEqual(['ns', 'pod'])
    expect(chainedNames(['ns', 'pod', 'node'], [], [])).toEqual([])
  })
})
