import { describe, expect, it } from 'vitest'

import { ALL, interpolatePrometheus } from './variables'
import { clusterOf, pickValue, queryOptions, resolveVariables, savedCurrent, sortOptions, toScope, type VariableContext, type VariableQueryRequest, movedBy } from './variableState'
import type { Variable } from './model'

// The variables of a dashboard at their values: the kinds query, custom, interval and cluster, and textbox and
// constant written in; each in order, each able to name the ones before it.

const ctx = (over: Partial<VariableContext> = {}): VariableContext => ({
  fromMs: Date.UTC(2026, 11, 3, 0, 0, 0),
  toMs: Date.UTC(2026, 11, 3, 6, 0, 0),
  clusters: [{ id: 'kind-a', name: 'Cluster A' }, { id: 'kind-b', name: 'Cluster B' }],
  scopeCluster: '*',
  selectedCluster: 'kind-b',
  selections: {},
  ...over,
})

function recorder(answers: Record<string, string[]>) {
  const asked: VariableQueryRequest[] = []
  const fetch = async (req: VariableQueryRequest) => {
    asked.push(req)
    const key = `${req.fn}:${req.label ?? ''}:${req.expr}`
    if (!(key in answers)) throw Object.assign(new Error('no answer'), { response: { status: 502, data: { detail: `no answer for ${key}` } } })
    return answers[key]
  }
  return { asked, fetch }
}

describe('resolveVariables', () => {
  it('writes the screen\'s range into a variable query as a panel\'s query has it', async () => {
    const variables: Variable[] = [{ name: 'pod', kind: 'query', store: 'prometheus', query: { fn: 'label_values', expr: 'increase(m[$__range]) > $__range_s', label: 'pod' } }]
    const { asked, fetch } = recorder({})
    await resolveVariables(variables, ctx(), fetch)
    // 00:00 to 06:00 is 21600 seconds
    expect(asked[0].expr).toBe('increase(m[21600s]) > 21600')
  })

  it('reads a query variable through the store with the variables before it written in, in order', async () => {
    const variables: Variable[] = [
      { name: 'cluster', kind: 'cluster', store: 'prometheus' },
      { name: 'namespace', kind: 'query', store: 'prometheus', query: { fn: 'label_values', expr: 'kube_pod_info{cluster="$cluster"}', label: 'namespace' }, sort: 1 },
      { name: 'pod', kind: 'query', store: 'prometheus', multi: true, includeAll: true, allValue: '.*', query: { fn: 'label_values', expr: 'kube_pod_info{namespace="$namespace"}', label: 'pod' } },
    ]
    const { asked, fetch } = recorder({
      'label_values:namespace:kube_pod_info{cluster=""}': ['web', 'db', 'web'],
      'label_values:pod:kube_pod_info{namespace="db"}': ['db-0', 'db-1'],
    })
    const out = await resolveVariables(variables, ctx(), fetch)
    expect(out.map((v) => [v.name, v.value])).toEqual([['cluster', ['kind-b']], ['namespace', ['db']], ['pod', ['db-0']]])
    expect(out[1].options.map((o) => o.value)).toEqual(['db', 'web'])
    expect(out[2].options.map((o) => o.value)).toEqual([ALL, 'db-0', 'db-1'])
    expect(asked.map((a) => [a.cluster, a.expr])).toEqual([['kind-b', 'kube_pod_info{cluster=""}'], ['kind-b', 'kube_pod_info{namespace="db"}']])
  })

  it('takes the values in the address when the options hold them, else the saved ones, else the first option', async () => {
    const custom: Variable = { name: 'env', kind: 'custom', multi: true, options: [{ text: 'Prod', value: 'prod' }, { text: 'Dev', value: 'dev' }, { text: 'QA', value: 'qa' }], current: { text: ['Dev'], value: ['dev'] } }
    const fetch = async () => []
    // a value of the address the list does not hold is said; a saved one that is gone is only the last choice seen
    expect((await resolveVariables([custom], ctx({ selections: { env: ['qa', 'prod', 'gone'] } }), fetch))[0]).toMatchObject({ value: ['qa', 'prod'], dropped: { from: 'address', values: ['gone'] } })
    expect((await resolveVariables([custom], ctx({ selections: { env: ['gone'] } }), fetch))[0]).toMatchObject({ value: ['dev'], dropped: { from: 'address', values: ['gone'] } })
    expect((await resolveVariables([custom], ctx(), fetch))[0]).toMatchObject({ value: ['dev'], text: ['Dev'] })
    const stale = (await resolveVariables([{ ...custom, current: { value: ['gone'] } }], ctx(), fetch))[0]
    expect([stale.value, stale.dropped]).toEqual([['prod'], undefined])
    // left in the address by a change of a variable above: that change moved the list
    expect((await resolveVariables([custom], ctx({ selections: { env: ['gone'] }, left: { env: ['gone'] } }), fetch))[0].dropped).toBeUndefined()
    expect((await resolveVariables([{ ...custom, includeAll: true }], ctx({ selections: { env: [ALL] } }), fetch))[0].value).toEqual([ALL])
  })

  it('names the variables a change can move: those that read it through others, and every query of a cluster', () => {
    const q = (name: string, expr: string): Variable => ({ name, kind: 'query', query: { fn: 'label_values', expr, label: name } })
    const all: Variable[] = [{ name: 'cluster', kind: 'cluster' }, q('namespace', 'up'), q('pod', 'up{namespace="$namespace"}'), q('container', 'up{pod="$pod"}'), q('job', 'up'), { name: 'env', kind: 'custom' }]
    expect(movedBy(all, 'namespace').sort()).toEqual(['container', 'pod'])
    expect(movedBy(all, 'cluster').sort()).toEqual(['container', 'job', 'namespace', 'pod'])
    expect(movedBy(all, 'env')).toEqual([])
  })

  it('says nothing of an auto step a link brought from another range', async () => {
    const v: Variable = { name: 'iv', kind: 'interval', options: [{ text: '1m', value: '1m' }, { text: '1h', value: '1h' }], current: { value: 'auto' }, ext: { auto: true, auto_count: 30, auto_min: '10s' } }
    const fetch = async () => []
    const at = (hours: number) => ctx({ toMs: Date.UTC(2026, 11, 3, hours, 0, 0), selections: { iv: ['5m'] } })
    // 5m is the step auto is at 3 hours, where the link was made; the range then moves to 6
    for (const hours of [3, 6]) expect((await resolveVariables([v], at(hours), fetch))[0].dropped).toBeUndefined()
  })

  it('works an auto interval out of the range, and keeps a chosen one', async () => {
    const v: Variable = { name: 'iv', kind: 'interval', options: [{ text: '1m', value: '1m' }, { text: '5m', value: '5m' }], current: { value: 'auto' }, ext: { auto: true, auto_count: 30, auto_min: '10s' } }
    const fetch = async () => []
    const auto = (await resolveVariables([v], ctx(), fetch))[0]
    expect([auto.value, auto.text]).toEqual([['10m'], ['auto']])
    expect((await resolveVariables([v], ctx({ selections: { iv: ['5m'] } }), fetch))[0].value).toEqual(['5m'])
    // the step a link carries, of its own range or another, and Grafana's name for auto are no missing values
    for (const asked of ['10m', '1h', '$__auto_interval_iv', 'auto']) expect((await resolveVariables([v], ctx({ selections: { iv: [asked] } }), fetch))[0].dropped).toBeUndefined()
  })

  it('offers the clusters the person reaches, only the scope cluster on a dashboard of one cluster', async () => {
    const v: Variable = { name: 'datasource', kind: 'cluster', store: 'prometheus' }
    const fetch = async () => []
    const any = (await resolveVariables([v], ctx({ selections: { datasource: ['kind-a'] } }), fetch))[0]
    expect([any.options.map((o) => o.value), any.value, any.text]).toEqual([['kind-a', 'kind-b'], ['kind-a'], ['Cluster A']])
    // a cluster of the address that is not listed is said
    expect((await resolveVariables([v], ctx({ selections: { datasource: ['prod'] } }), fetch))[0].dropped).toEqual({ from: 'address', values: ['prod'] })
    const one = (await resolveVariables([v], ctx({ scopeCluster: 'kind-a', selections: { datasource: ['kind-b'] } }), fetch))[0]
    expect([one.options.map((o) => o.value), one.value]).toEqual([['kind-a'], ['kind-a']])
  })

  it('writes a textbox from the address and a constant from its value, which no one sees', async () => {
    const variables: Variable[] = [
      { name: 'filter', kind: 'textbox', ext: { query: 'api' } },
      { name: 'job', kind: 'constant', ext: { query: 'node-exporter' }, hide: 0 },
    ]
    const out = await resolveVariables(variables, ctx({ selections: { filter: ['web'] } }), async () => [])
    expect(out.map((v) => [v.name, v.value, v.hide])).toEqual([['filter', ['web'], 0], ['job', ['node-exporter'], 2]])
    expect(interpolatePrometheus('up{job="$job",x=~"$filter"}', { variables: toScope(out, true), fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }).text).toBe('up{job="node-exporter",x=~"web"}')
  })

  it('writes a date variable as the format says, from the address, the saved day or today in its zone', async () => {
    const at = Date.UTC(2026, 11, 9, 20, 0, 0)
    const v: Variable = { name: 'day', kind: 'date', ext: { format: 'DD.MM.YYYY', timezone: 'Asia/Seoul' } }
    const today = (await resolveVariables([v], ctx({ nowMs: at }), async () => []))[0]
    expect([today.value, today.day]).toEqual([['10.12.2026'], '2026-12-10'])
    const saved = (await resolveVariables([{ ...v, current: { text: '2026-01-02', value: '2026-01-02' } }], ctx({ nowMs: at }), async () => []))[0]
    expect(saved.value).toEqual(['02.01.2026'])
    const asked = (await resolveVariables([{ ...v, current: { text: '2026-01-02', value: '2026-01-02' } }], ctx({ nowMs: at, selections: { day: ['2026-03-04'] } }), async () => []))[0]
    expect(asked.value).toEqual(['04.03.2026'])
    const bad = (await resolveVariables([v], ctx({ nowMs: at, selections: { day: ['soon'] } }), async () => []))[0]
    expect(bad.day).toBe('2026-12-10')
    expect(bad.error).toBe('day soon')
    const zone = (await resolveVariables([{ ...v, ext: { timezone: 'Mars/Base' } }], ctx({ nowMs: at }), async () => []))[0]
    expect(zone.error).toBe('time zone Mars/Base')
    expect((await resolveVariables([v], ctx({ nowMs: at }), async () => []))[0].error).toBeUndefined()
    expect(interpolatePrometheus('x{d="$day"}', { variables: toScope([asked], true), fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }).text).toBe('x{d="04.03.2026"}')
  })

  it('keeps a variable whose store does not answer at its saved value, says why and goes on', async () => {
    const variables: Variable[] = [
      { name: 'ns', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'namespace' }, current: { text: 'web', value: 'web' } },
      { name: 'env', kind: 'custom', options: [{ text: 'a', value: 'a' }] },
      { name: 'sw', kind: 'datasource', current: { value: 'true' } },
    ]
    const out = await resolveVariables(variables, ctx(), recorder({}).fetch)
    expect(out[0]).toMatchObject({ value: ['web'], error: 'no answer for label_values:namespace:' })
    expect(out[1].value).toEqual(['a'])
    expect(out[2]).toMatchObject({ value: ['true'], notRun: true })
  })

  it('keeps the value the address chose when the options cannot be read, as free text', async () => {
    const ns: Variable = { name: 'ns', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'namespace' }, current: { text: 'staging', value: 'staging' } }
    const child: Variable = { name: 'pod', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'pod', expr: 'up{namespace="$ns"}' } }
    const { asked, fetch } = recorder({})
    const out = await resolveVariables([ns, child], ctx({ selections: { ns: ['pr"od'] } }), fetch)
    expect(out[0]).toMatchObject({ value: ['pr"od'], text: ['pr"od'], allowCustom: true, error: 'no answer for label_values:namespace:' })
    // the variable built on it reads with that value, escaped into its string
    expect(asked[1].expr).toBe('up{namespace="pr\\"od"}')
    const many = { ...ns, multi: true }
    expect((await resolveVariables([many], ctx({ selections: { ns: ['a', 'b'] } }), recorder({}).fetch))[0].value).toEqual(['a', 'b'])
    // All without a custom all value stands for options nobody read
    expect((await resolveVariables([{ ...many, includeAll: true }], ctx({ selections: { ns: [ALL] } }), recorder({}).fetch))[0].value).toEqual(['staging'])
  })
})

describe('a variable that is not read at all', () => {
  it('keeps the value the address chose when the variable before it could not be read', async () => {
    const ns: Variable = { name: 'ns', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'namespace' } }
    const child: Variable = { name: 'pod', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'pod', expr: 'up{namespace="$ns"}' } }
    const out = await resolveVariables([ns, child], ctx({ selections: { pod: ['web'] } }), recorder({}).fetch)
    expect(out[1]).toMatchObject({ value: ['web'], unreadParent: 'ns' })
  })

  it('keeps it when its query is refused', async () => {
    const q: Variable = { name: 'q', kind: 'textbox', current: { text: 'a b', value: 'a b' } }
    const child: Variable = { name: 'pod', kind: 'query', store: 'prometheus', query: { fn: 'raw', expr: 'up * $q' } }
    const out = await resolveVariables([q, child], ctx({ selections: { pod: ['web'] } }), recorder({}).fetch)
    expect(out[1].refused).toBe('q')
    expect(out[1].value).toEqual(['web'])
  })
})

describe('the pieces', () => {
  it('cuts query answers with the regex (group 1, or text and value) and drops repeats', () => {
    expect(queryOptions(['pod-a-1', 'pod-b-2', 'other', 'pod-a-3'], '/pod-(\\w)-\\d/')).toEqual([{ text: 'a', value: 'a' }, { text: 'b', value: 'b' }])
    expect(queryOptions(['x=1;y=One'], '/x=(?<value>\\d);y=(?<text>\\w+)/')).toEqual([{ text: 'One', value: '1' }])
    expect(queryOptions(['b', 'a'], '')).toEqual([{ text: 'b', value: 'b' }, { text: 'a', value: 'a' }])
  })

  it("sorts as Grafana's eight sorts do", () => {
    const o = ['b10', 'a2', 'B1', 'a10'].map((s) => ({ text: s, value: s }))
    const texts = (sort: number) => sortOptions(o, sort).map((x) => x.text)
    expect([texts(0), texts(1), texts(2), texts(3), texts(5), texts(7)]).toEqual([
      ['b10', 'a2', 'B1', 'a10'],
      ['B1', 'a10', 'a2', 'b10'],
      ['b10', 'a2', 'a10', 'B1'],
      ['B1', 'a2', 'b10', 'a10'],
      ['a10', 'a2', 'B1', 'b10'],
      ['a2', 'a10', 'B1', 'b10'],
    ])
  })

  it('reads the current Grafana saved, a value or a list', () => {
    expect(savedCurrent({ text: 'All', value: '$__all' })).toEqual({ value: [ALL], text: ['All'] })
    expect(savedCurrent({ text: ['A', 'B'], value: ['a', 'b'] })).toEqual({ value: ['a', 'b'], text: ['A', 'B'] })
    expect(savedCurrent(null)).toBeNull()
    expect(pickValue([{ text: 'x', value: 'x' }], false, false, undefined, null)).toEqual({ value: ['x'], text: ['x'] })
  })

  it('runs the queries on the scope cluster, else the cluster variable, else the one selected', () => {
    const v = (value: string) => [{ name: 'c', label: 'c', kind: 'cluster', hide: 0, multi: false, includeAll: false, options: [], value: [value], text: [value] }]
    expect(clusterOf(v('kind-a'), { scopeCluster: 'kind-x', selectedCluster: 'kind-b' })).toBe('kind-x')
    expect(clusterOf(v('kind-a'), { scopeCluster: '*', selectedCluster: 'kind-b' })).toBe('kind-a')
    expect(clusterOf([], { scopeCluster: '*', selectedCluster: 'kind-b' })).toBe('kind-b')
    // an empty cluster variable is the console's cluster, never every cluster
    expect(clusterOf(v(''), { scopeCluster: '*', selectedCluster: 'kind-b' })).toBe('kind-b')
    expect(clusterOf([{ ...v('x')[0], value: [] }], { scopeCluster: '', selectedCluster: 'kind-b' })).toBe('kind-b')
    expect(toScope(v('kind-a'), true)[0].value).toEqual([''])
    expect(toScope(v('kind-a'))[0].value).toEqual(['kind-a'])
  })

  it('marks a required variable with nothing chosen as unchosen for the queries naming it', () => {
    const base = { name: 'n', label: 'n', kind: 'custom', hide: 0, multi: true, includeAll: false, options: [], value: [] as string[], text: [] as string[] }
    expect(toScope([{ ...base, required: true }])[0].unchosen).toBe(true)
    expect(toScope([{ ...base, required: true, value: ['a'], text: ['a'] }])[0].unchosen).toBeUndefined()
    expect(toScope([base])[0].unchosen).toBeUndefined()
  })
})
