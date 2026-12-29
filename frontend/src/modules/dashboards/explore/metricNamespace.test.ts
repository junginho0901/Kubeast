import { describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, traceApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { findMetricNames, pickMetricNames, type ReadNames } from './metricChips'

// The names of the namespace a question is of stand first, whatever language the question is in and whatever the names
// are called, and no one family of names fills a cut list.

const family = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}_${String(i).padStart(4, '0')}`)

// a store of thousands of names, cut at 200 in its own order; `held` are the names the series of the namespaces have
function store(all: string[], held: string[]) {
  const asked: (string[] | undefined)[] = []
  const read: ReadNames = async (word, first) => {
    asked.push(first)
    const hit = [...all].sort().filter((n) => n.includes(word))
    const names = first ? [...held, ...hit.filter((n) => !held.includes(n))] : hit
    return { names: names.slice(0, 200), truncated: names.length > 200, ...(first ? { inside: held.length } : {}) }
  }
  return { read, asked }
}

describe.each([
  ['shop', 'shopの支払いはどれくらい遅い', ['zz_checkout_seconds', 'zz_cart_total'], 'aaa_exporter'],
  ['billing-prod', 'billing-prod 결제가 얼마나 느린가', ['q_invoice_latency', 'q_refunds'], 'code:recorded'],
])('a question of the namespace %s that shares no letter with a name', (namespace, question, held, large) => {
  it('is told the namespace\'s names first', async () => {
    const s = store([...family(large, 3000), ...held], held)
    const got = await findMetricNames(s.read, question, { namespaces: [namespace, 'other'] })
    expect(got.names.slice(0, held.length).sort()).toEqual([...held].sort())
    // every read that may be cut asks for it
    expect(s.asked.every((first) => first?.join() === namespace)).toBe(true)
  })
  it('asks the same of a picked namespace that the words do not name', async () => {
    const s = store([...family(large, 3000), ...held], held)
    const got = await findMetricNames(s.read, '?', { picked: namespace })
    expect(got.names.slice(0, held.length).sort()).toEqual([...held].sort())
  })
})

describe('a list that has to be cut', () => {
  it('takes each first word in turn among names no word tells apart', () => {
    const picked = pickMetricNames('どうですか', [...family('apiserver', 3000), 'kube_info', 'up'], 20)
    expect(picked).toContain('kube_info')
    expect(picked).toContain('up')
    expect(picked).toHaveLength(20)
  })
  it('finds a word written for many in a name written for one, and the other way', () => {
    expect(pickMetricNames('policies', [...family('a', 300), 'x_policy_total'])[0]).toBe('x_policy_total')
    expect(pickMetricNames('entry', [...family('a', 300), 'x_entries_total'])[0]).toBe('x_entries_total')
  })
  it('keeps room for a name outside the namespace that holds a word of the question', () => {
    const held = family('mine', 400)
    const picked = pickMetricNames('node memory', [...held, 'node_memory_bytes'], 200, new Set(held))
    expect(picked).toContain('node_memory_bytes')
    expect(picked).toHaveLength(200)
  })
  it('is left as it was when nothing is cut', () => {
    expect(pickMetricNames('hello', ['b_x', 'a_y', 'b_z'])).toEqual(['b_x', 'a_y', 'b_z'])
  })
})
