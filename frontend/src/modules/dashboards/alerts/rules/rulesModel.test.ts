import { describe, expect, it } from 'vitest'
import { alertRulesLayer } from './rulesLayer'
import { filterRules, ruleFixYaml, rulesView, sortRules, unhealthy } from './rulesModel'

const answer = {
  available: true,
  rules: [
    { group: 'b', name: 'Quiet', type: 'alerting', query: 'up == 0', for_seconds: 60, state: 'inactive', health: 'ok' },
    { group: 'a', name: 'Hot', type: 'alerting', query: 'rate(x[5m]) > 1', state: 'firing', health: 'ok', alerts: [{ state: 'firing' }, { state: 'pending' }] },
    { group: 'a', name: 'Broken', type: 'alerting', query: 'bad(', state: 'inactive', health: 'err', last_error: 'parse error' },
    { group: 'a', name: 'rec', type: 'recording', query: 'sum(x)' },
  ],
}

describe('rulesView', () => {
  it('keeps alerting rules and counts their alerts', () => {
    const v = rulesView(answer)
    expect(v.kind).toBe('rules')
    if (v.kind !== 'rules') return
    expect(v.rows.map((r) => r.name)).toEqual(['Quiet', 'Hot', 'Broken'])
    expect(v.rows[1]).toMatchObject({ firing: 1, pending: 1 })
    expect(v.shared).toBe(false)
  })

  it('says none for a cluster with no Prometheus', () => {
    expect(rulesView({ available: false })).toEqual({ kind: 'none' })
  })
})

describe('ruleFixYaml', () => {
  it('writes the name, query, wait and, as comments, the group and the last error on one line each', () => {
    const v = rulesView(answer)
    if (v.kind !== 'rules') throw new Error('rules')
    const broken = v.rows.find((r) => r.name === 'Broken')!
    expect(ruleFixYaml(broken)).toBe('- alert: "Broken"\n  expr: "bad("\n# group: a\n# last_error: parse error')
    const quiet = v.rows.find((r) => r.name === 'Quiet')!
    expect(ruleFixYaml(quiet)).toBe('- alert: "Quiet"\n  expr: "up == 0"\n  for: 60s\n# group: b')
    expect(ruleFixYaml({ ...broken, lastError: 'a\nb  c' })).toContain('# last_error: a b c')
  })
})

describe('row keys', () => {
  it('differ for two rules of one group and name, and follow the answer order after sorting and filtering', () => {
    const v = rulesView({
      rules: [
        { group: 'g', name: 'X', type: 'alerting', query: 'a > 1', state: 'inactive' },
        { group: 'g', name: 'X', type: 'alerting', query: 'a > 2', state: 'firing' },
      ],
    })
    if (v.kind !== 'rules') throw new Error('rules')
    expect(new Set(v.rows.map((r) => r.key)).size).toBe(2)
    expect(sortRules(v.rows).map((r) => r.key)).toEqual(['1', '0'])
    expect(filterRules(v.rows, 'a > 2').map((r) => r.key)).toEqual(['1'])
  })
})

describe('sortRules and filterRules', () => {
  it('puts failing rules first, then firing, then the rest by group and name', () => {
    const v = rulesView(answer)
    if (v.kind !== 'rules') throw new Error('rules')
    expect(sortRules(v.rows).map((r) => r.name)).toEqual(['Broken', 'Hot', 'Quiet'])
    expect(unhealthy(v.rows[2])).toBe(true)
  })

  it('filters on name, group or query ignoring case', () => {
    const v = rulesView(answer)
    if (v.kind !== 'rules') throw new Error('rules')
    expect(filterRules(v.rows, 'HOT').map((r) => r.name)).toEqual(['Hot'])
    expect(filterRules(v.rows, 'up ==').map((r) => r.name)).toEqual(['Quiet'])
    expect(filterRules(v.rows, ' ')).toHaveLength(3)
  })
})

describe('rules without a cluster label', () => {
  it('counts them and marks a row that has only its name and state', () => {
    const v = rulesView({ shared: true, unlabelled: 2, rules: [{ group: 'g', name: 'Summed', type: 'alerting', query: '', state: 'firing', hidden: true, alerts: [{ state: 'firing' }] }] })
    if (v.kind !== 'rules') throw new Error('rules')
    expect(v.unlabelled).toBe(2)
    expect(v.rows[0]).toMatchObject({ hidden: true, firing: 1 })
    const layer = alertRulesLayer({ cluster: 'c', limited: false, error: null, view: rulesView({ shared: true, unlabelled: 2, rules: [] }) })
    expect(layer?.summary).not.toContain('no alerting rules')
    expect(layer?.data).toMatchObject({ state: 'hidden', rules_without_cluster_label_hidden: 2 })
  })
})
