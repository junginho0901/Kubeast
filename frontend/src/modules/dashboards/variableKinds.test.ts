import { describe, expect, it } from 'vitest'

import { interpolatePromQL } from './variables'
import { resolveVariables, toScope, type VariableContext } from './variableState'
import { injectFilters } from './adhoc'
import { panelRequests, type PanelContext } from './queries'
import type { Panel, Variable } from './model'

const ctx = (selections: Record<string, string[]> = {}): VariableContext => ({
  fromMs: 0, toMs: 3_600_000, clusters: [], scopeCluster: 'kind-a', selectedCluster: 'kind-a', selections,
})
const none = async () => []

describe('ad hoc, group by and switch variables', () => {
  const adhoc: Variable = { name: 'f', kind: 'adhoc', ext: { filters: [{ key: 'namespace', operator: '=', value: 'prod' }], baseFilters: [{ key: 'job', operator: '=', value: 'a' }] } } as Variable
  it('an ad hoc variable gives its base filters and the saved ones, the address replacing the saved ones', async () => {
    const [v] = await resolveVariables([adhoc], ctx(), none)
    expect(v.filters?.map((f) => f.key)).toEqual(['job', 'namespace'])
    const [w] = await resolveVariables([adhoc], ctx({ f: ['pod|=~|a.*'] }), none)
    expect(w.filters?.map((f) => `${f.key}${f.operator}${f.value}`)).toEqual(['job=a', 'pod=~a.*'])
    const [x] = await resolveVariables([adhoc], ctx({ f: ['|=|'] }), none)
    expect(x.filters?.map((f) => f.key)).toEqual(['job'])
  })
  it('a group by variable keeps plain label names and writes a comma list', async () => {
    const gb = { name: 'g', kind: 'groupby', options: [{ text: 'pod', value: 'pod' }] } as Variable
    const [v] = await resolveVariables([gb], ctx({ g: ['pod', 'bad name', 'node'] }), none)
    expect(v.value).toEqual(['pod', 'node'])
    expect(interpolatePromQL('sum by ($g) (up)', { variables: toScope([v], true), fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }).text).toBe('sum by (pod,node) (up)')
  })
  it('a switch variable is one of its two values', async () => {
    const sw = { name: 's', kind: 'switch', ext: { enabledValue: 'yes', disabledValue: 'no' } } as Variable
    expect((await resolveVariables([sw], ctx(), none))[0].value).toEqual(['no'])
    expect((await resolveVariables([sw], ctx({ s: ['yes'] }), none))[0].value).toEqual(['yes'])
    expect((await resolveVariables([sw], ctx({ s: ['other'] }), none))[0].value).toEqual(['no'])
  })
})

describe('ad hoc filters reach the queries', () => {
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'sum(rate(x_total[5m]))' }] } as Panel
  const base: PanelContext = { cluster: 'c', range: 'r', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 }, dashboard: 'd', widthPx: 800 } as PanelContext
  it('writes the filters into the query a panel sends, and not into one with none', () => {
    const text = (ctx: PanelContext) => JSON.stringify(panelRequests(panel, ctx))
    expect(text({ ...base, adhoc: [{ key: 'namespace', operator: '=', value: 'prod' }] })).toContain('x_total{namespace=\\"prod\\"}')
    expect(text(base)).not.toContain('namespace')
  })
  it('never lets a value out of its string', () => {
    expect(injectFilters('prometheus', 'up', [{ key: 'a', operator: '=', value: '"} or vector(1) or up{b="' }])).toBe('up{a="\\"} or vector(1) or up{b=\\""}')
  })
})
