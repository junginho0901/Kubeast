import { describe, expect, it, vi } from 'vitest'

import { metricNamesFor } from './exploreAi'
import { chipGridClass, chipShown, pickMetricNames, questionTerms, searchWord } from './metricChips'
import { metricNamesOfCache, type CompletionSource } from './source'

// 200 names in alphabetical order that stop before kube_*: what the store's cut gave on a cluster with many families
const CUT = Array.from({ length: 200 }, (_, i) => `apiserver_metric_${String(i).padStart(3, '0')}`)
const RESTARTS = 'kube_pod_container_status_restarts_total'
const ALL = [...CUT, RESTARTS, 'kube_pod_info', 'node_cpu_seconds_total']
const ASKED = '최근 1시간동안 재시작한 default 파드 메트릭'

// a source whose store answers like the server: names holding the word, sorted, cut at 200
function storeSource(cached: string[] | null = null) {
  const reads: string[] = []
  const source = {
    suggest: vi.fn(async (ctx: { prefix: string }) => {
      reads.push(ctx.prefix)
      const items = ALL.filter((n) => n.includes(ctx.prefix)).sort().slice(0, 200).map((label) => ({ kind: 'metric' as const, label, insert: label }))
      return { items }
    }),
    cachedMetrics: () => (cached ? { names: cached, complete: false } : null),
  } as unknown as CompletionSource
  return { source, reads }
}

describe('the words of a question', () => {
  it('keeps a word ending in us, ss or is and cuts a plural s', () => {
    expect(questionTerms('status process analysis bytes restarts')).toEqual(['status', 'process', 'analysis', 'byte', 'restart'])
    expect(questionTerms('cpus gpus vcpus')).toEqual(['cpu', 'gpu', 'vcpu'])
  })

  it('reads the one word of the status-named restart metric and of a Korean question with 상태', () => {
    expect(searchWord('kube pod container status restarts total')).toBe('restart')
    expect(searchWord('재시작 상태')).toBe('restart')
    expect(pickMetricNames('재시작 상태', ['up', 'kube_pod_container_status_restarts_total'], 5)[0]).toBe('kube_pod_container_status_restarts_total')
  })
})

describe('the names the AI is told of', () => {
  it('reproduces the cut: the first 200 hold no restart name', () => {
    expect(ALL.slice(0, 200).some((n) => n.includes('restart'))).toBe(false)
  })

  it('reads the question’s one word once, so the restart question gets the restart name from a list that was cut', async () => {
    const { source, reads } = storeSource()
    const { names } = await metricNamesFor(source, ASKED)
    expect(reads).toEqual(['restart'])
    expect(names).toContain(RESTARTS)
    expect(names.length).toBeLessThanOrEqual(200)
  })

  it('reads every name only when the word read gave none or the question has no such word: two reads at most', async () => {
    const none = storeSource()
    expect((await metricNamesFor(none.source, 'zzzz')).names).toHaveLength(200)
    expect(none.reads).toEqual(['zzzz', ''])
    const noWord = storeSource()
    await metricNamesFor(noWord.source, '파드')
    expect(noWord.reads).toEqual([''])
  })

  it('ranks by how many words a name holds, a broad word weighing little: the restart name is not pushed out by pod names', () => {
    const pods = Array.from({ length: 250 }, (_, i) => `kube_pod_metric_${i}`)
    const picked = pickMetricNames('pods that restarted', [...pods, RESTARTS])
    expect(picked[0]).toBe(RESTARTS)
    expect(picked).toHaveLength(200)
    expect(pickMetricNames('hello', ALL)).toEqual(ALL.slice(0, 200))
    expect(pickMetricNames('restart', ALL)).toHaveLength(200)
  })

  it('finds the word of a Korean or English question', () => {
    expect(questionTerms('재시작')).toEqual(['restart'])
    expect(searchWord(ASKED)).toBe('restart')
    expect(searchWord('pods that restarted')).toBe('restart')
    expect(searchWord('파드')).toBe('')
  })
})

describe('the example questions', () => {
  const known = (names: string[], complete: boolean) => ({ names, complete })

  it('hides a question only when the names read are the whole list and lack what it needs', () => {
    expect(chipShown([], known([], true))).toBe(true)
    expect(chipShown(['a_total'], null)).toBe(true)
    expect(chipShown(['a_total'], known(['b_total'], false))).toBe(true)
    expect(chipShown(['a_total'], known(['b_total'], true))).toBe(false)
    expect(chipShown(['a_total'], known(['a_total'], true))).toBe(true)
  })

  it('reads the cache entries without reading: every name once, whole only for an uncut read of every name', () => {
    const entry = (word: string, value: unknown) => [['dashboards', 'explore', 'metrics', 'c', '', word, 'kept'], { value }] as const
    expect(metricNamesOfCache([])).toBeNull()
    expect(metricNamesOfCache([entry('', { available: false, metrics: [] })])).toBeNull()
    expect(metricNamesOfCache([entry('', { available: true, metrics: [{ name: 'up' }, 'go_goroutines'] }), entry('kube', { available: true, metrics: [{ name: 'kube_pod_info' }] })]))
      .toEqual({ names: ['up', 'go_goroutines', 'kube_pod_info'], complete: true })
    expect(metricNamesOfCache([entry('', { available: true, truncated: true, metrics: [{ name: 'up' }] })])).toEqual({ names: ['up'], complete: false })
    expect(metricNamesOfCache([entry('kube', { available: true, metrics: [{ name: 'kube_pod_info' }] })])).toEqual({ names: ['kube_pod_info'], complete: false })
  })

  it('lays 4 out as 2 and 2 and 5 as 3 and 2, 6 as 3 and 3', () => {
    expect(chipGridClass(6)).toContain('lg:grid-cols-3')
    expect(chipGridClass(5)).toContain('lg:grid-cols-3')
    expect(chipGridClass(4)).not.toContain('lg:grid-cols-3')
    expect(chipGridClass(4)).toContain('sm:grid-cols-2')
    expect(chipGridClass(1)).toBe('grid-cols-1')
  })
})
