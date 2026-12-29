import { describe, expect, it } from 'vitest'

import { chipGridClass, chipShown, findMetricNames, pickMetricNames, questionTerms, searchWord, type ReadNames } from './metricChips'
import { metricNamesOfCache } from './source'

// 200 names in alphabetical order that stop before kube_*: what the store's cut gave on a cluster with many families
const CUT = Array.from({ length: 200 }, (_, i) => `apiserver_metric_${String(i).padStart(3, '0')}`)
const RESTARTS = 'kube_pod_container_status_restarts_total'
const ALL = [...CUT, RESTARTS, 'kube_pod_info', 'node_cpu_seconds_total']
const ASKED = '최근 1시간동안 재시작한 default 파드 메트릭'

// a store that answers like the server: names holding the word, sorted, cut at 200
function storeRead() {
  const reads: string[] = []
  const read: ReadNames = async (word) => {
    reads.push(word)
    const hit = ALL.filter((n) => n.includes(word)).sort()
    return { names: hit.slice(0, 200), truncated: hit.length > 200 }
  }
  return { read, reads }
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

  it('reads the question’s word, so the restart question gets the restart name from a list that was cut', async () => {
    const { read, reads } = storeRead()
    const got = await findMetricNames(read, ASKED)
    expect(reads).toContain('restart')
    expect(got.names).toContain(RESTARTS)
    expect(got.names.length).toBeLessThanOrEqual(200)
  })

  it('reads every name only when no word was found', async () => {
    const none = storeRead()
    const got = await findMetricNames(none.read, 'zzzz')
    expect(got.names).toHaveLength(200)
    expect(got.cut).toBe(true)
    expect(none.reads).toEqual(['zzzz', ''])
  })

  it('ranks by how many words a name holds, a broad word weighing little: the restart name is not pushed out by pod names', () => {
    const pods = Array.from({ length: 250 }, (_, i) => `kube_pod_metric_${i}`)
    const picked = pickMetricNames('pods that restarted', [...pods, RESTARTS])
    expect(picked[0]).toBe(RESTARTS)
    expect(picked).toHaveLength(200)
    // with no word to go by, a cut list takes each first word in turn: the one large family does not fill it
    expect(pickMetricNames('hello', ALL)).toHaveLength(200)
    expect(pickMetricNames('hello', ALL)).toContain(RESTARTS)
    expect(pickMetricNames('hello', ALL.slice(0, 150))).toEqual(ALL.slice(0, 150))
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
