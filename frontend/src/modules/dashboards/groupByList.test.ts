import { describe, expect, it } from 'vitest'

import { interpolatePromQL, type Scope, type ScopeVariable } from './variables'

// A value of any kind that stands in a by, without, on or ignoring list must be label names: otherwise the query is
// not sent (`refused`), as a free-text value outside a string is.

const at = (v: Partial<ScopeVariable> & { name: string; value: string[] }): Scope => ({
  fromMs: 0,
  toMs: 1,
  interval: '15s',
  intervalMs: 15000,
  variables: [{ kind: 'custom', multi: true, includeAll: false, text: v.value, options: v.value, ...v }],
})

describe('a value in a label list', () => {
  it('is kept when it is label names', () => {
    const r = interpolatePromQL('sum by ($g) (up)', at({ name: 'g', kind: 'groupby', value: ['pod', 'namespace'] }))
    expect(r.refused).toBeUndefined()
    expect(r.text).toBe('sum by (pod,namespace) (up)')
  })

  it('refuses a custom option that closes the list', () => {
    const r = interpolatePromQL('sum by ($g) (up)', at({ name: 'g', value: ['pod) or vector(1) or sum by (x'] }))
    expect(r.refused).toBe('g')
  })

  it('refuses it in without, on and ignoring too', () => {
    for (const kw of ['without', 'on', 'ignoring']) {
      const r = interpolatePromQL(`a / ${kw} ($g) b`, at({ name: 'g', value: ['x) or y'] }))
      expect(r.refused, kw).toBe('g')
    }
  })

  it('leaves a value elsewhere as it was written', () => {
    const r = interpolatePromQL('up{job=~"$g"}', at({ name: 'g', value: ['a', 'b'] }))
    expect(r.refused).toBeUndefined()
    expect(r.text).toBe('up{job=~"(a|b)"}')
  })
})

describe('a query variable value outside strings', () => {
  it('is refused in a list however many names come before it', () => {
    const names = 'namespace, pod, container, instance, job, node, cluster, region, zone, endpoint, service'
    const r = interpolatePromQL(`sum by (${names}, $g) (up)`, at({ name: 'g', kind: 'query', multi: false, value: ['x) or vector(1) or sum by (y'] }))
    expect(r.refused).toBe('g')
  })

  it('is refused where it is an argument, not a name or a number', () => {
    const r = interpolatePromQL('topk($n, up)', at({ name: 'n', kind: 'query', multi: false, value: ['5, up) or vector(1) or topk(1'] }))
    expect(r.refused).toBe('n')
  })

  it('is kept as a number or a name', () => {
    const r = interpolatePromQL('topk($n, up)', at({ name: 'n', kind: 'query', multi: false, value: ['5'] }))
    expect(r.refused).toBeUndefined()
    expect(r.text).toBe('topk(5, up)')
  })

  it('is left as written when an author wrote it (custom)', () => {
    const r = interpolatePromQL('topk($n, up)', at({ name: 'n', kind: 'custom', multi: false, value: ['5, up) or vector(1) or topk(1'] }))
    expect(r.refused).toBeUndefined()
  })
})

describe('nothing chosen in a label list', () => {
  const empty = (kind: ScopeVariable['kind'] = 'groupby', name = 'g') => at({ name, kind, value: [], text: [], options: ['pod', 'job'] })
  it('is an empty list: all series into one group, and the query is sent', () => {
    const r = interpolatePromQL('sum by ($g) (rate(up[5m]))', empty())
    expect(r.refused).toBeUndefined()
    expect(r.text).toBe('sum by () (rate(up[5m]))')
  })
  it('takes the comma beside it away, before, after or between names', () => {
    expect(interpolatePromQL('sum by (job, $g) (up)', empty()).text).toBe('sum by (job) (up)')
    expect(interpolatePromQL('sum by ($g, job) (up)', empty()).text).toBe('sum by (job) (up)')
    expect(interpolatePromQL('sum by (job, $g, pod) (up)', empty()).text).toBe('sum by (job, pod) (up)')
  })
  it('is the same for a custom variable and without', () => {
    expect(interpolatePromQL('sum without ($g) (up)', empty('custom')).text).toBe('sum without () (up)')
  })
  it('still refuses what is written there when it is not label names', () => {
    expect(interpolatePromQL('sum by (job, $g) (up)', at({ name: 'g', kind: 'query', multi: false, value: ['x) or vector(1)'] })).refused).toBe('g')
  })
  it('does not reach a place outside a list: there an empty value is still refused', () => {
    expect(interpolatePromQL('topk($g, up)', at({ name: 'g', kind: 'query', multi: false, value: [''] })).refused).toBe('g')
  })
})
