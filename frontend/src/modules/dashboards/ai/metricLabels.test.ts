import { describe, expect, it, vi } from 'vitest'
import { LABEL_METRICS_MAX, metricLabelsFor } from './metricLabels'
import { seriesSelector } from '../explore/completion'

// The label names a Prometheus query task is told: one read, of the metrics the query will read.

const read = (names: string[], more = {}) => vi.fn(async () => ({ names, truncated: false, ...more }))

describe('the label names of the metrics a query will read', () => {
  it('asks the box\'s metric and the listed ones that hold a word of the question, in one read', async () => {
    const r = read(['__name__', 'kubernetes_namespace', 'kubernetes_pod_name'])
    const got = await metricLabelsFor(r, 'up', ['app_restarts_total', 'node_load1'], 'restarts by pod')
    expect(r).toHaveBeenCalledTimes(1)
    expect(r).toHaveBeenCalledWith(['up', 'app_restarts_total'])
    // the name a word of the question means first
    // node_load1 was not read for: the list is a part, and is said to be
    expect(got).toEqual({ names: ['kubernetes_pod_name', 'kubernetes_namespace'], failed: '', cut: true })
  })

  it('asks every name when neither the box nor a word names a metric, and says the list is whole', async () => {
    const r = read(['job'])
    const got = await metricLabelsFor(r, '', ['node_load1'], 'how busy is it')
    expect(r).toHaveBeenCalledWith('')
    expect(got).toEqual({ names: ['job'], failed: '', cut: false })
  })

  it('asks one metric by its name alone', async () => {
    const r = read(['job'])
    expect((await metricLabelsFor(r, 'up', ['up'], '')).cut).toBe(false)
    expect((await metricLabelsFor(r, 'up', ['up', 'node_load1'], '')).cut).toBe(true)
    expect(r).toHaveBeenCalledWith('up')
  })

  it('asks of at most the cap, and says a longer list of names is cut', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `restart_${i}_total`)
    const r = read(Array.from({ length: 150 }, (_, i) => `l${i}`))
    const got = await metricLabelsFor(r, '', many, 'restarts')
    expect((r.mock.calls[0] as unknown as [string[]])[0]).toHaveLength(LABEL_METRICS_MAX)
    expect(got.names).toHaveLength(100)
    expect(got.cut).toBe(true)
  })

  it('says why a read failed and calls the list cut', async () => {
    const r = vi.fn(async () => { throw new Error('timeout') })
    expect(await metricLabelsFor(r, 'up', [], '')).toEqual({ names: [], failed: 'timeout', cut: true })
  })

  it('takes a word of a name whole, with its endings, not letters inside another word', async () => {
    const r = read(['job'])
    await metricLabelsFor(r, '', ['etcd_operations_total', 'duration_seconds', 'periods_total', 'jobs_failed_total', 'http.server.requests'], 'failed job ratio per request')
    expect(r).toHaveBeenCalledWith(['jobs_failed_total', 'http.server.requests'])
  })

  it('reads one series of a histogram for all three, with the bound label of its buckets', async () => {
    const r = read(['path'])
    const got = await metricLabelsFor(r, '', ['rq_seconds_bucket', 'rq_seconds_count', 'rq_seconds_sum'], 'rq seconds')
    expect(r).toHaveBeenCalledWith('rq_seconds_count')
    expect(got).toEqual({ names: ['path', 'le'], failed: '', cut: false })
    // without its count series in the list the buckets are read themselves
    await metricLabelsFor(r, 'rq_seconds_bucket', [], '')
    expect(r).toHaveBeenLastCalledWith('rq_seconds_bucket')
  })

  it.each(['_sum', '_count'])('adds the buckets\' bound label where the question chose the %s series alone', async (end) => {
    const got = await metricLabelsFor(read(['path']), `rq_seconds${end}`, ['rq_seconds_bucket', 'rq_seconds_count', 'rq_seconds_sum'], '')
    expect(got.names).toEqual(['path', 'le'])
  })

  it('reads a name with dots, and calls the list cut where a name cannot be read', async () => {
    const r = read(['job'])
    expect((await metricLabelsFor(r, 'up', ['up', 'http.server.duration'], 'server duration')).cut).toBe(false)
    expect(r).toHaveBeenCalledWith(['up', 'http.server.duration'])
    expect((await metricLabelsFor(r, 'up', ['up', 'temp-duration'], 'server duration')).cut).toBe(true)
    expect(r).toHaveBeenLastCalledWith('up')
  })

  it('calls the labels of some metrics a part where the list of names was itself cut, and the whole read whole', async () => {
    const r = read(['job'])
    expect((await metricLabelsFor(r, 'up', ['up'], '', true)).cut).toBe(true)
    expect((await metricLabelsFor(r, '', ['node_load1'], '', true)).cut).toBe(false)
  })

  it('writes the selector of one name or of several', () => {
    expect(seriesSelector('up')).toBe('up')
    expect(seriesSelector(['up', 'a:b_total', 'not a name'])).toBe('{__name__=~"up|a:b_total"}')
    expect(seriesSelector('a.b')).toBe('{__name__=~"a[.]b"}')
    expect(seriesSelector('')).toBeUndefined()
    expect(seriesSelector([])).toBeUndefined()
  })
})
