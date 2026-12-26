import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyVariableForm, variableForm } from './edit/draft'
import type { Panel, Variable } from './model'
import { MULTI_SERIES_MAX, refreshFloorSeconds, savedClusters } from './multiCluster'
import { limiter, panelRequests, panelView, requestKey, type Frame, type PanelContext } from './queries'
import { panelReadOf, type Kept, type ReadSnapshot } from './usePanelResult'
import { clustersOf, resolveVariables, type VariableContext } from './variableState'

interface Case { name: string; variable: Variable; clusters: string[] }
const cases = JSON.parse(readFileSync('../services/dashboards-service-go/internal/api/testdata/cluster_refs_cases.json', 'utf8')) as Case[]

const clusterIds = Array.from({ length: 12 }, (_, i) => `c${i + 1}`)
const ctx = (over: Partial<VariableContext> = {}): VariableContext => ({
  fromMs: 0, toMs: 3_600_000, clusters: clusterIds.map((id) => ({ id, name: `name-${id}` })), scopeCluster: '*', selectedCluster: 'c3', selections: {}, ...over,
})
const variable = (over: Partial<Variable> = {}): Variable => ({ name: 'cluster', kind: 'cluster', multi: true, ...over })
const noFetch = async () => []
const chosen = async (v: Variable, over: Partial<VariableContext> = {}) => (await resolveVariables([v], ctx(over), noFetch))[0].value

describe('the clusters a saved default names', () => {
  it.each(cases)('reads $name as the server does', (c) => {
    expect(savedClusters(c.variable)).toEqual(c.clusters)
  })
})

describe('a cluster variable of several values', () => {
  const saved = { current: { value: ['c5', 'gone', 'c2'] } }

  it('opens on the address, else the saved clusters that exist, else the selected one, never the first', async () => {
    expect(await chosen(variable(saved), { selections: { cluster: ['c4', 'c1'] } })).toEqual(['c4', 'c1'])
    expect(await chosen(variable(saved))).toEqual(['c2', 'c5'])
    // the one that is gone is said, and so is a cluster of the address that is not listed
    expect((await resolveVariables([variable(saved)], ctx({ clusters: [] }), noFetch))[0].dropped).toBeUndefined()
    expect((await resolveVariables([variable(saved)], ctx(), noFetch))[0].dropped).toEqual({ from: 'saved', values: ['gone'] })
    expect((await resolveVariables([variable()], ctx({ selections: { cluster: ['prod'] } }), noFetch))[0]).toMatchObject({ value: ['c3'], dropped: { from: 'address', values: ['prod'] } })
    expect(await chosen(variable({ current: { value: ['gone'] } }))).toEqual(['c3'])
    expect(await chosen(variable())).toEqual(['c3'])
  })

  it('leaves a Grafana data source value and a variable of one value on the selected cluster', async () => {
    expect(await chosen(variable({ current: { value: 'c5' }, ext: { 'datasource.query': 'prometheus' } }))).toEqual(['c3'])
    expect(await chosen(variable({ ...saved, multi: false }))).toEqual(['c3'])
    expect(await chosen(variable(saved), { scopeCluster: 'c7' })).toEqual(['c7'])
  })

  it('reads at most the limit, also from the address, and says how many it holds', async () => {
    const vars = await resolveVariables([variable()], ctx({ selections: { cluster: clusterIds.slice(0, 11) } }), noFetch)
    expect(clustersOf(vars, ctx())).toEqual({ ids: clusterIds.slice(0, 10), chosen: 11 })
    expect(clustersOf(vars, ctx({ maxClusters: 2 }))).toEqual({ ids: ['c1', 'c2'], chosen: 11 })
  })

  it("gives a query variable the union of the clusters' values and names the cluster that did not answer", async () => {
    const q: Variable = { name: 'job', kind: 'query', query: { fn: 'label_values', label: 'job' } }
    const vars = await resolveVariables([variable(), q], ctx({ selections: { cluster: ['c1', 'c2', 'c4'] } }), async (req) => {
      if (req.cluster === 'c4') throw new Error('down')
      return req.cluster === 'c1' ? ['api', 'web'] : ['web', 'db']
    })
    expect(vars[1].options.map((o) => o.value)).toEqual(['api', 'web', 'db'])
    expect(vars[1].partial).toEqual([{ cluster: 'c4', error: 'down' }])
    expect(vars[1].error).toBeUndefined()
  })

  it('waits once for a cluster that does not answer, and asks again one that did or one all failed like', async () => {
    const q = (name: string): Variable => ({ name, kind: 'query', query: { fn: 'label_values', label: name } })
    const run = async (fail: (cluster: string) => number | undefined) => {
      const asked: string[] = []
      const vars = await resolveVariables([variable(), q('job'), q('pod')], ctx({ selections: { cluster: ['c1', 'c2'] } }), async (req) => {
        asked.push(req.cluster)
        const status = fail(req.cluster)
        if (status !== undefined) throw Object.assign(new Error(`status ${status}`), { response: { status } })
        return ['api']
      })
      return { asked, partial: vars[2].partial?.map((p) => p.cluster) }
    }
    expect(await run((c) => (c === 'c2' ? 502 : undefined))).toEqual({ asked: ['c1', 'c2', 'c1'], partial: ['c2'] })
    expect((await run((c) => (c === 'c2' ? 403 : undefined))).asked).toEqual(['c1', 'c2', 'c1', 'c2'])
    expect((await run(() => 502)).asked).toEqual(['c1', 'c2', 'c1', 'c2'])
  })

  it('reads a shared cluster variable over its clusters and waits once for a silent one', async () => {
    const shared = variable({ libraryVariable: { id: 'l1', name: 'where', uses: 1 } } as Partial<Variable>)
    const q = (name: string): Variable => ({ name, kind: 'query', query: { fn: 'label_values', label: name } })
    const asked: string[] = []
    const vars = await resolveVariables([shared, q('job'), q('pod')], ctx({ selections: { cluster: ['c1', 'c2'] } }), async (req) => {
      asked.push(req.cluster)
      if (req.cluster === 'c2') throw Object.assign(new Error('timeout'), { response: { status: 504 } })
      return ['api']
    })
    expect([vars[0].library, vars[0].value, asked]).toEqual([{ name: 'where', uses: 1 }, ['c1', 'c2'], ['c1', 'c2', 'c1']])
  })

  it('keeps multi when the editor saves the variable', () => {
    expect(applyVariableForm(variable(), variableForm(variable())).multi).toBe(true)
    expect(applyVariableForm(variable(), { ...variableForm(variable()), multi: false }).multi).toBeUndefined()
  })
})

const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }, { refId: 'L', store: 'loki', expr: 'rate({a="b"}[1m])' }] }
const panelCtx = (over: Partial<PanelContext> = {}): PanelContext => ({ cluster: 'c1', fromMs: 0, toMs: 3_600_000, widthPx: 400, scope: { variables: [], fromMs: 0, toMs: 3_600_000 }, ...over })
const two = [{ id: 'c1', name: 'one', namespaces: ['x'] }, { id: 'c2', name: 'two' }]

describe("a panel's requests over several clusters", () => {
  it('asks each Prometheus query once a cluster, each with its own namespaces, and no log store', () => {
    const requests = panelRequests(panel, panelCtx({ clusters: two, namespaces: ['first'] }))
    const prom = requests.filter((r) => r.kind === 'prometheus')
    expect(prom.map((r) => r.cluster)).toEqual(['c1', 'c2'])
    expect(prom.map((r) => (r.kind === 'prometheus' ? r.namespaces : null))).toEqual([['x'], undefined])
    expect(new Set(prom.map((r) => JSON.stringify(requestKey(r)))).size).toBe(2)
    expect(requests.filter((r) => r.kind === 'skipped').map((r) => (r.kind === 'skipped' ? r.reason : ''))).toEqual(['multiCluster'])
  })

  it('leaves one cluster as it was', () => {
    expect(panelRequests(panel, panelCtx({ clusters: [two[0]] }))).toEqual(panelRequests(panel, panelCtx()))
  })

  it('is another view when a cluster goes', () => {
    expect(panelView(panel, panelCtx({ clusters: two }))).not.toBe(panelView(panel, panelCtx({ clusters: [...two, { id: 'c3', name: 'three' }] })))
  })
})

const frame = (labels: Record<string, string>, refId = 'A'): Frame => ({ refId, name: 'raw', labels, times: [1], values: [1] })
const failure = (status: number, detail = 'no') => Object.assign(new Error(detail), { response: { status, data: { detail }, headers: {} } })
const read = (cluster: string, over: Partial<ReadSnapshot> & { frames?: Frame[]; legend?: string } = {}): ReadSnapshot => {
  const { frames, legend, ...rest } = over
  return {
    skipped: false, pending: false, failed: false, refId: 'A', dataUpdatedAt: 10, errorUpdatedAt: 0, from: { cluster: { id: cluster, name: `name-${cluster}` }, legend },
    ...(frames ? { data: { frames, moreSeries: 0 } } : {}), ...rest,
  }
}
const names = (frames: Frame[] | undefined) => frames?.map((f) => f.name)

describe('the store\'s infos of several clusters', () => {
  it('are put together once each, apart from the warnings, and are absent when no read gave any', () => {
    const data = (infos?: string[]) => ({ frames: [frame({})], moreSeries: 0, ...(infos ? { infos } : {}) })
    const both = panelReadOf(null, [read('a', { data: data(['one', 'two']) }), read('b', { data: data(['two']) })]).read.result
    expect([both?.infos, both?.warnings]).toEqual([['one', 'two'], undefined])
    expect(panelReadOf(null, [read('a', { data: data() }), read('b', { data: data() })]).read.result).not.toHaveProperty('infos')
  })
})

describe("a panel's answer over several clusters", () => {
  it('labels each series with the cluster asked and tells the clusters apart by name', () => {
    const { read: out } = panelReadOf(null, [read('c1', { frames: [frame({ job: 'a', cluster: 'stored' })] }), read('c2', { frames: [frame({ job: 'a' })] })])
    expect(out.result?.frames.map((f) => f.labels)).toEqual([{ job: 'a', cluster: 'c1', exported_cluster: 'stored' }, { job: 'a', cluster: 'c2' }])
    expect(names(out.result?.frames)).toEqual(['{job="a"} · name-c1', '{job="a"} · name-c2'])
  })

  it('writes the cluster asked where the legend says {{cluster}}', () => {
    const { read: out } = panelReadOf(null, [read('c1', { legend: '{{job}} on {{cluster}}', frames: [frame({ job: 'a', cluster: 'stored' })] })])
    expect(names(out.result?.frames)).toEqual(['a on c1'])
  })

  it('draws the clusters that answered and says the one that did not', () => {
    const { read: out } = panelReadOf(null, [read('c1', { frames: [frame({})] }), read('c2', { failed: true, error: failure(503) })])
    expect(out.error).toBeUndefined()
    expect(out.result?.frames).toHaveLength(1)
    expect(out.clusterNotes).toEqual([{ cluster: 'c2', name: 'name-c2', kind: 'unreachable' }])
  })

  it('does not wait for a slow cluster', () => {
    const { read: out } = panelReadOf(null, [read('c1', { frames: [frame({})] }), read('c2', { pending: true })])
    expect(out).toMatchObject({ loading: false, refreshing: true })
    expect(out.result?.frames).toHaveLength(1)
  })

  it("keeps a failed or read-again cluster's series and takes down a refused one's", () => {
    const both = panelReadOf(null, [read('c1', { frames: [frame({})] }), read('c2', { frames: [frame({})] })], 'v')
    const kept = both.kept as Kept
    const again = panelReadOf(kept, [read('c1', { frames: [frame({})] }), read('c2', { pending: true })], 'v')
    expect(again.read.result?.frames.map((f) => f.labels.cluster)).toEqual(['c1', 'c2'])
    const broken = panelReadOf(kept, [read('c1', { frames: [frame({})] }), read('c2', { failed: true, error: failure(502) })], 'v')
    expect(broken.read.result?.frames.map((f) => f.labels.cluster)).toEqual(['c1', 'c2'])
    const refused = panelReadOf(kept, [read('c1', { pending: true }), read('c2', { failed: true, error: failure(403) })], 'v')
    expect(refused.read.result?.frames.map((f) => f.labels.cluster)).toEqual(['c1'])
    const gone = panelReadOf(kept, [read('c1', { pending: true })], 'other')
    expect(gone.read.result).toBeNull()
  })

  it("is the panel's failure when every cluster is refused or the query is not taken", () => {
    const all = panelReadOf(null, [read('c1', { failed: true, error: failure(403) }), read('c2', { failed: true, error: failure(403) })])
    expect(all.read.error).toBeDefined()
    expect(all.read.result).toBeNull()
    const bad = panelReadOf(null, [read('c1', { frames: [frame({})] }), read('c2', { failed: true, error: failure(400) })])
    expect(bad.read.error).toBeDefined()
  })

  it('draws 200 series and counts the rest', () => {
    const many = Array.from({ length: 150 }, (_, i) => frame({ i: String(i) }))
    const { read: out } = panelReadOf(null, [read('c1', { frames: many }), read('c2', { frames: many })])
    expect(out.result?.frames).toHaveLength(MULTI_SERIES_MAX)
    expect(out.result?.moreSeries).toBe(100)
  })
})

describe('the reads a minute', () => {
  afterEach(() => vi.useRealTimers())

  it('slows a refresh to three quarters of the limit', () => {
    expect([refreshFloorSeconds(7 * 12, 240), refreshFloorSeconds(10 * 12, 240), refreshFloorSeconds(7 * 24, 240), refreshFloorSeconds(12, 240)]).toEqual([30, 40, 56, 30])
    // with the limit unknown the pool's default is taken, and no number of reads goes under 30 seconds
    expect([refreshFloorSeconds(120, undefined), refreshFloorSeconds(2, undefined), refreshFloorSeconds(0, 240)]).toEqual([40, 30, 30])
  })

  it('waits out a 429 and every one of 250 reads is answered in the end', async () => {
    vi.useFakeTimers()
    // the pool's bucket: 240, refilled 4 a second, each refusal naming a second
    let tokens = 240
    let at = Date.now()
    let refused = 0
    const task = async () => {
      tokens = Math.min(240, tokens + ((Date.now() - at) / 1000) * 4)
      at = Date.now()
      if (tokens < 1) {
        refused++
        throw Object.assign(new Error('limit'), { response: { status: 429, headers: { 'retry-after': '1' } } })
      }
      tokens--
      return 1
    }
    const line = limiter(6)
    line.setPerMinute(240)
    const all = Promise.allSettled(Array.from({ length: 250 }, () => line.run(task, true)))
    await vi.advanceTimersByTimeAsync(60_000)
    const answers = await all
    expect(refused).toBeGreaterThan(0)
    expect(answers.filter((a) => a.status === 'fulfilled')).toHaveLength(250)
  })

  it('leaves a refusal that names no wait as it is', async () => {
    let calls = 0
    const line = limiter(6)
    await expect(line.run(async () => { calls++; throw failure(429) }, true)).rejects.toThrow()
    expect(calls).toBe(1)
  })
})
