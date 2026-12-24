import { describe, expect, it } from 'vitest'

import { referencedNames, variableDependencies } from './variableDependencies'
import type { Variable } from '../model'

const q = (name: string, expr: string, extra: Partial<Variable> = {}): Variable => ({ name, kind: 'query', query: { fn: 'label_values', expr }, ...extra })

describe('referencedNames', () => {
  it('reads every spelling of a reference once, in written order', () => {
    expect(referencedNames('up{a="$x", b=~"${y:regex}", c="[[z]]", d="$x"}')).toEqual(['x', 'y', 'z'])
    expect(referencedNames('no references')).toEqual([])
  })
})

describe('variableDependencies', () => {
  it('works what each variable reads and how deep it sits', () => {
    const deps = variableDependencies([
      q('cluster', 'up'),
      q('ns', 'kube_pod_info{cluster="$cluster"}'),
      q('pod', 'kube_pod_info{namespace="$ns", cluster="$cluster"}'),
      { name: 'free', kind: 'textbox' },
    ])
    expect(deps.map((d) => [d.name, d.reads, d.level, d.late])).toEqual([
      ['cluster', [], 0, []],
      ['ns', ['cluster'], 1, []],
      ['pod', ['ns', 'cluster'], 2, []],
      ['free', [], 0, []],
    ])
  })

  it('marks a variable read before it is defined, and ignores itself, built-ins and unknown names', () => {
    const deps = variableDependencies([
      q('a', 'up{x="$b", self="$a", t="$__interval", u="$nothing"}'),
      q('b', 'up'),
    ])
    expect(deps[0]).toMatchObject({ name: 'a', reads: ['b'], late: ['b'], level: 0 })
    expect(deps[1].reads).toEqual([])
  })

  it('the regex and the label hold no dependency (they are used as written); the all value is a read but is never late (Y-7)', () => {
    const regex = variableDependencies([q('env', 'up'), { name: 'app', kind: 'query', query: { fn: 'label_values', expr: 'up', label: '$env' }, regex: '/$env-.*/' }])
    expect(regex[1].reads).toEqual([])
    const all = variableDependencies([{ name: 'app', kind: 'query', query: { fn: 'label_values', expr: 'up' }, allValue: '$env' }, q('env', 'up')])
    expect(all[0]).toMatchObject({ reads: ['env'], late: [], level: 0 })
  })
})
