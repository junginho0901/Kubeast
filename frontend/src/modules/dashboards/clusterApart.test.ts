import { describe, expect, it } from 'vitest'

// What a panel of several clusters works out, names and tells: no value of one cluster meets, names or opens another's.

import { capSeries, clusterFrame } from './clusterMerge'
import { heatmapGrid } from './panels/distribution'
import { fillBelowBands } from './panels/timeseries'
import { limiter } from './queries'
import { panelReadOf, type ReadSnapshot } from './usePanelResult'
import { runExpressions } from './expressions'
import type { Panel, Query } from './model'
import { MULTI_SERIES_MAX } from './multiCluster'
import { panelShown, queriesShown } from './panelState'
import { fieldFor, matches } from './panels/common'
import { valueItemsOf } from './panels/valueItems'
import { xySeries } from './panels/xy'
import type { Frame } from './queries'
import { transformResult } from './transforms'

const at = (cluster: string, refId: string, value: number, labels: Record<string, string> = {}, legend?: string): Frame =>
  clusterFrame({ refId, name: 'raw', labels, times: [1], values: [value] }, { cluster: { id: cluster, name: cluster.toUpperCase() }, legend, expr: 'up' })
const math = (refId: string, expression: string): Query => ({ refId, ext: { datasource: { type: '__expr__', uid: '__expr__' }, type: 'math', expression } } as unknown as Query)
const result = (frames: Frame[]) => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const panel = (over: Partial<Panel> = {}): Panel => ({ kind: 'stat', queries: [{ refId: 'A', expr: 'up' }], ...over }) as Panel

describe('expressions over several clusters', () => {
  const queries = [{ refId: 'A', expr: 'a' }, { refId: 'B', expr: 'b' }, math('C', '$A / $B')] as Query[]

  it('never divide one cluster\'s series by another\'s', () => {
    expect(runExpressions(queries, [at('a', 'A', 6), at('b', 'B', 2)]).frames.filter((f) => f.refId === 'C')).toEqual([])
  })

  it('work each cluster out apart and name the result by it', () => {
    const made = runExpressions(queries, [at('a', 'A', 6), at('b', 'A', 8), at('a', 'B', 2), at('b', 'B', 2)]).frames.filter((f) => f.refId === 'C')
    expect(made.map((f) => [f.name, f.values[0], f.of?.id])).toEqual([['C · A', 3, 'a'], ['C · B', 4, 'b']])
  })

  it('give a config query\'s settings to its own cluster\'s series alone', () => {
    const out = transformResult(result([at('a', 'A', 1), at('b', 'A', 1), at('a', 'config', 10), at('b', 'config', 99)]),
      [{ id: 'configFromData', options: { mappings: [{ fieldName: 'raw', handlerKey: 'max' }, { fieldName: 'up', handlerKey: 'max' }] } }] as never, 'gauge', [])
    expect(out.result.frames.map((f) => fieldFor(panel(), f, 0).max)).toEqual([10, 99])
  })

  it('add a calculation\'s columns within a cluster', () => {
    const out = transformResult(result([at('a', 'A', 6), at('b', 'A', 8), at('a', 'B', 2), at('b', 'B', 1)]),
      [{ id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum' }, replaceFields: true } }] as never, 'timeseries', [])
    expect(out.result.frames.map((f) => [f.values[0], fieldFor(panel(), f, 0).name])).toEqual([[8, 'Total · A'], [9, 'Total · B']])
  })

  it('join table rows of one cluster with its own alone', () => {
    const out = transformResult(result([at('a', 'A', 6, { pod: 'p' }), at('b', 'A', 8, { pod: 'p' }), at('a', 'B', 2, { pod: 'p' }), at('b', 'B', 1, { pod: 'p' })]),
      [{ id: 'joinByField', options: { byField: 'pod', mode: 'outer' } }] as never, 'table', [{ refId: 'A', ext: { format: 'table' } }, { refId: 'B', ext: { format: 'table' } }] as never)
    const column = (name: string) => out.result.tables![0].fields.find((f) => (f.displayName ?? f.name) === name)?.values
    expect(column('cluster')).toEqual(['a', 'b'])
    expect([column('Value #A'), column('Value #B')]).toEqual([[6, 8], [2, 1]])
  })

  it('pair an XY chart\'s x and y of one cluster', () => {
    const x = (c: string, v: number) => at(c, 'X', v)
    const out = xySeries(panel({ kind: 'xychart', ext: { options: { dims: { x: 'up' } } } }), [x('a', 1), x('b', 100), at('a', 'Y', 2), at('b', 'Y', 200)])
    expect(out.series.map((s) => s.points)).toEqual([[{ x: 1, y: 2 }], [{ x: 100, y: 200 }]])
  })
})

const tableFormat = [{ refId: 'A', ext: { format: 'table' } }, { refId: 'B', ext: { format: 'table' } }] as never
// two namespaces of one name, one on each cluster
const rows = () => result([at('a', 'A', 1, { namespace: 'mon' }), at('b', 'A', 2, { namespace: 'mon' }), at('a', 'B', 10, { namespace: 'mon' }), at('b', 'B', 20, { namespace: 'mon' })])
const columnsAfter = (transforms: unknown[]) => {
  const table = transformResult(rows(), transforms as never, 'table', tableFormat).result.tables![0]
  return Object.fromEntries(table.fields.map((f) => [f.displayName ?? f.name, f.values]))
}

describe('the column of clusters', () => {
  const droppers = [
    ['organize', { id: 'organize', options: { excludeByName: { cluster: true, Time: true } } }],
    ['filterFieldsByName', { id: 'filterFieldsByName', options: { include: { names: ['namespace', 'Value #A', 'Value #B'] } } }],
  ] as const

  it.each(droppers)('stays through %s, so a merge after it keeps the clusters\' rows apart', (_name, drop) => {
    const got = columnsAfter([drop, { id: 'merge', options: {} }])
    expect(got.cluster).toEqual(['a', 'b'])
    expect([got['Value #A'], got['Value #B']]).toEqual([[1, 2], [10, 20]])
  })

  it.each(droppers)('stays through %s, so a join after it loses no cluster', (_name, drop) => {
    const got = columnsAfter([drop, { id: 'joinByField', options: { byField: 'namespace', mode: 'outer' } }])
    expect([got.cluster, got['Value #A'], got['Value #B']]).toEqual([['a', 'b'], [1, 2], [10, 20]])
  })

  it('stays through labelsToFields that keeps other labels', () => {
    const out = transformResult(rows(), [{ id: 'labelsToFields', options: { keepLabels: ['namespace'] } }] as never, 'table', [])
    expect(out.result.tables!.map((t) => t.fields.find((f) => f.name === 'cluster')?.values)).toEqual([['a'], ['b'], ['a'], ['b']])
  })
})

describe('a calculation after a join on time', () => {
  it('works each cluster out by its own columns and names the column by it', () => {
    const input = result([at('a', 'A', 100, {}, 'requests'), at('b', 'A', 200, {}, 'requests'), at('a', 'B', 1, {}, 'errors'), at('b', 'B', 20, {}, 'errors')])
    const out = transformResult(input, [
      { id: 'joinByField', options: { byField: 'Time', mode: 'outer' } },
      { id: 'calculateField', options: { mode: 'binary', binary: { left: 'errors', operator: '/', right: 'requests' }, alias: 'Ratio', replaceFields: true } },
    ] as never, 'timeseries', [])
    expect(out.result.frames.map((f) => [f.name, f.values[0]])).toEqual([['Ratio · A', 0.01], ['Ratio · B', 0.1]])
  })
})

describe('a cluster one of whose queries failed on the first read', () => {
  it('is not drawn in part: its calls are not counted as calls with no error', () => {
    const read = (cluster: string, refId: string, value: number | null): ReadSnapshot => ({
      skipped: false, pending: false, failed: value === null, refId, dataUpdatedAt: 10, errorUpdatedAt: 0, from: { cluster: { id: cluster, name: cluster.toUpperCase() } },
      ...(value === null ? { error: Object.assign(new Error('timeout'), { response: { status: 502 } }) } : { data: { frames: [{ refId, name: 'n', labels: {}, times: [1], values: [value] }], moreSeries: 0 } }),
    })
    const { read: out } = panelReadOf(null, [read('a', 'A', 1000), read('a', 'B', 0), read('b', 'A', 1000), read('b', 'B', null)])
    expect(out.result?.frames.map((f) => [f.of?.id, f.refId])).toEqual([['a', 'A'], ['a', 'B']])
    expect(out.clusterNotes?.map((n) => n.cluster)).toEqual(['b'])
  })
})

describe('a saved name on the series of several clusters', () => {
  const two = () => result([at('a', 'A', 1, {}, 'low'), at('a', 'A', 5, {}, 'high'), at('b', 'A', 2, {}, 'low'), at('b', 'A', 3, {}, 'high')])

  it('filters and sorts by it', () => {
    const run = (transforms: unknown[]) => transformResult(two(), transforms as never, 'table', [{ refId: 'A', ext: { format: 'table' } }] as never)
    expect(run([{ id: 'sortBy', options: { sort: [{ field: 'Value', desc: true }] } }]).result.tables![0].fields.length).toBeGreaterThan(0)
    const wide = (transforms: unknown[]) => transformResult(result([at('a', 'A', 5, {}, 'high')]), transforms as never, 'timeseries', []).result.tables![0]
    expect(wide([{ id: 'filterByValue', options: { filters: [{ fieldName: 'high', config: { id: 'greater', options: { value: 100 } } }], type: 'include', match: 'any' } }]).fields[0].values).toEqual([])
  })

  it('draws a band between two series of one cluster', () => {
    const names = ['low · A', 'high · A', 'low · B', 'high · B']
    const fields = names.map((name) => ({ name, cluster: name.slice(-1), ...(name.startsWith('high') ? { fillBelowTo: 'low' } : {}) }))
    expect(fillBelowBands(fields as never, [], names).map((b) => b.series)).toEqual([[2, 1], [4, 3]])
  })

  it('keeps the named series of a panel of one cluster, whatever dots its name has', () => {
    const names = ['low', 'low · x', 'high · x']
    const fields = names.map((name) => ({ name, ...(name.startsWith('high') ? { fillBelowTo: 'low' } : {}) }))
    expect(fillBelowBands(fields as never, [], names).map((b) => b.series)).toEqual([[3, 1]])
  })

  it("writes the cluster once on a comparison's series", () => {
    const f = at('a', 'A', 1, { job: 'api' })
    const earlier = { ...f, name: `${f.name} (1 day earlier)`, tail: ' (1 day earlier)' }
    expect(fieldFor({ kind: 'timeseries' } as Panel, earlier, 0).name).toBe(earlier.name)
  })
})

describe('le buckets of several clusters', () => {
  const bucket = (c: string, le: string, v: number) => at(c, 'A', v, { le })

  it('are not added where the clusters count into different bounds', () => {
    const grid = heatmapGrid({ kind: 'heatmap' } as Panel, [bucket('a', '0.1', 10), bucket('a', '+Inf', 30), bucket('b', '0.25', 5), bucket('b', '+Inf', 15)])
    expect([grid.rows, grid.notes]).toEqual([[], ['leDiffer']])
    const cut = heatmapGrid({ kind: 'heatmap' } as Panel, [bucket('a', '0.1', 10), bucket('a', '+Inf', 30), bucket('b', '+Inf', 15)], true)
    expect(cut.notes).toEqual(['leCapped'])
    expect(heatmapGrid({ kind: 'heatmap' } as Panel, [bucket('a', '0.1', 10), bucket('a', '+Inf', 30), bucket('b', '0.1', 5), bucket('b', '+Inf', 15)]).rows).toHaveLength(2)
  })
})

describe('the places of the line', () => {
  it('leaves half of them to the others when one cluster hangs', () => {
    const line = limiter(6)
    let started = 0
    const hang = () => { started++; return new Promise<void>(() => undefined) }
    for (let i = 0; i < 10; i++) void line.run(hang, true, 'stuck')
    expect(started).toBe(3)
    for (let i = 0; i < 10; i++) void line.run(hang, true)
    expect(started).toBe(6)
  })
})

describe('the names of several clusters\' series', () => {
  it('keep the cluster after a display name, once', () => {
    const name = (displayName: string, f = at('b', 'A', 1, { job: 'api' })) => fieldFor(panel({ fieldDefaults: { displayName } }), f, 0).name
    expect(name('CPU')).toBe('CPU · B')
    expect(name('CPU ${__field.labels.cluster}')).toBe('CPU b')
    expect(name('${__series.name}')).toBe('{job="api"} · B')
    expect(name('CPU', at('b', 'A', 1, {}, '{{cluster}}'))).toBe('CPU · B')
    expect(fieldFor(panel(), at('b', 'A', 1, {}, '{{cluster}}'), 0).name).toBe('b')
  })

  it('match a setting saved under the name one cluster shows', () => {
    const f = at('b', 'A', 1, {}, 'api')
    expect(matches({ kind: 'byName', value: 'api' }, f, f.name)).toBe(true)
    expect(matches({ kind: 'byRegexp', value: '/^api$/' }, f, f.name)).toBe(true)
    expect(matches({ kind: 'byNames', value: { names: ['api'] } }, f, f.name)).toBe(true)
  })

  it('share the series limit between the clusters', () => {
    const many = (c: string, n: number) => Array.from({ length: n }, (_, i) => at(c, 'A', i, { i: String(i) }))
    const { frames, more } = capSeries([...many('a', 300), ...many('b', 200), ...many('c', 5)])
    const count = (c: string) => frames.filter((f) => f.of?.id === c).length
    expect([count('a'), count('b'), count('c'), more]).toEqual([98, 97, 5, 305])
    expect(frames).toHaveLength(MULTI_SERIES_MAX)
  })
})

describe("a row of another cluster's value menu", () => {
  const items = (labels: Record<string, string>) => valueItemsOf({
    row: { fields: {}, labels } as never, labels, links: [{ url: '/explore?cluster=a', title: 'x' }, { url: 'https://example.com/x', title: 'y' }],
    write: (s) => s, cluster: 'a', sameCluster: true, severalClusters: true,
    access: { modules: { known: true, names: ['monitoring', 'explore', 'dashboards'] }, has: () => true, grant: () => null },
    filter: { current: [], change: () => undefined },
  })

  it('opens nothing in the console and offers no filter by the screen\'s cluster label', () => {
    const own = items({ cluster: 'a', namespace: 'mon', pod: 'p-0' })
    const other = items({ cluster: 'b', namespace: 'mon', pod: 'p-0' })
    expect(own.chips.map((c) => c.kind)).toContain('Pod')
    expect(other.chips).toEqual([])
    expect(items({ namespace: 'mon', pod: 'p-0' }).chips).toEqual([])
    expect(other.links.every((l) => l.target.kind !== 'console')).toBe(true)
    expect(other.filters?.map((f) => f.key)).not.toContain('cluster')
  })
})

describe('what the AI is told of several clusters', () => {
  it('counts no series of a cluster whose values are old, and tells a query once', () => {
    const read = { result: result([at('a', 'A', 1), at('b', 'A', 1)]), loading: false, refreshing: false, unavailable: false, staleClusters: ['b'] }
    expect(panelShown(read, 't', 'timeseries').series).toBe(1)
    expect(queriesShown([{ ref: 'A', source: 'prometheus', expr: 'up' }, { ref: 'A', source: 'prometheus', expr: 'up' }]).queries).toHaveLength(1)
  })
})
