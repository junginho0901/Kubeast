import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', async (real) => ({ ...(await real<object>()), client: { get } }))

import { findMetricNames, type ReadNames } from './metricChips'
import { completionSource, metricNamesOfCache } from './source'

// The names the AI help reads: every name taken a few of each first word, a namespace's own first by the words too.

const FROM = Date.UTC(2026, 11, 4)

// a store cut at 200: a namespace's names first, the rest in its own order
function store(all: string[], held: string[]) {
  const asked: [string, string[] | undefined][] = []
  const read: ReadNames = async (word, first) => {
    asked.push([word, first])
    const hit = [...all].sort().filter((n) => n.includes(word))
    const inside = first?.length ? hit.filter((n) => held.includes(n)) : []
    const names = [...inside, ...hit.filter((n) => !inside.includes(n))].slice(0, 200)
    return { names, truncated: hit.length > 200, ...(first?.length ? { inside: Math.min(inside.length, 200) } : {}) }
  }
  return { read, asked }
}
const family = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}_${String(i).padStart(4, '0')}`)

beforeEach(() => get.mockReset())

describe('the read of every name', () => {
  it('asks for a few of each first word with no namespace to put first', async () => {
    const s = store(family('a', 300), [])
    await findMetricNames(s.read, '?')
    expect(s.asked).toEqual([['', []]])
  })

  it('is sent with spread and no namespace, and kept among the names read', async () => {
    get.mockResolvedValue({ data: { available: true, metrics: ['up'] } })
    const kept: [unknown, unknown][] = []
    const source = completionSource({ store: 'prometheus', cluster: 'c1', fromMs: FROM, toMs: FROM + 3_600_000, read: async (key, read) => { const data = await read(); kept.push([key, data]); return data } })
    expect((await source.metricNames!('', [])).names).toEqual(['up'])
    expect(get.mock.calls[0][1].params).toMatchObject({ limit: 200, spread: 1 })
    expect(get.mock.calls[0][1].params).not.toHaveProperty('namespace')
    expect(metricNamesOfCache(kept)).toMatchObject({ names: ['up'], complete: true })
  })
})

describe('a read by a word of the question', () => {
  const held = [...family('mine', 400), 'zz_latency']

  it('asks for the namespace too, so its name past the cut is told', async () => {
    const s = store([...family('aaa_latency', 3000), ...held], held)
    const got = await findMetricNames(s.read, 'shop latency', { namespaces: ['shop'] })
    expect(got.names[0]).toBe('zz_latency')
    expect(s.asked.every(([, first]) => first?.[0] === 'shop')).toBe(true)
  })

  it('stops the names that hold none of the words at eighty, once a word found some, and says the list is cut', async () => {
    const s = store([...family('aaa', 150), 'zz_latency_a', 'zz_latency_b'], ['zz_latency_a'])
    const got = await findMetricNames(s.read, 'shop latency', { namespaces: ['shop'] })
    expect(got.names).toHaveLength(80)
    expect(got.names.slice(0, 2)).toEqual(['zz_latency_a', 'zz_latency_b'])
    expect(got.cut).toBe(true)
  })

  it.each([
    ['shop latency', 'shop', 'zz_latency', 'aaa'],
    ['결제 error', '결제', 'zz_error', 'bbb'],
  ])('gives a whole list that fits as it is: %s', async (question, space, held, other) => {
    const s = store([...family(other, 150), `${held}_a`], [`${held}_a`])
    const cached = { names: [...family(other, 150), `${held}_a`], complete: true }
    const got = await findMetricNames(s.read, question, { namespaces: [space], cached })
    expect(got.names).toHaveLength(151)
    expect(got.cut).toBe(false)
  })

  it.each([
    ['shop latency', 'shop', 'latency', 'aaa'],
    ['pay error', 'pay', 'error', 'bbb'],
  ])('stops the names with no word before the cut, so the names with a word keep the room: %s', async (question, space, word, other) => {
    const wordless = family(other, 180)
    const outside = family(`zz_${word}`, 120)
    const s = store([...wordless, ...outside], wordless)
    const got = await findMetricNames(s.read, question, { namespaces: [space] })
    expect(got.names.filter((n) => n.includes(word))).toHaveLength(120)
    expect(got.names.filter((n) => n.startsWith(other))).toHaveLength(30)
    expect(got.cut).toBe(true)
  })

  it('keeps every name that holds a word, past eighty', async () => {
    const s = store([...family('aaa', 3000), ...family('latency', 150)], ['latency_0000'])
    const got = await findMetricNames(s.read, 'shop latency', { namespaces: ['shop'] })
    expect(got.names.filter((n) => n.startsWith('latency'))).toHaveLength(150)
    expect(got.names).toHaveLength(150)
  })
})

it.each([
  'shop 말고 다른 곳의 latency', 'latency except shop', 'latency not in shop',
  'shop은 빼고 latency', 'shop을 제외한 latency', 'shop 네임스페이스는 제외하고 latency', 'shop 네임스페이스를 뺀 latency', 'latency excluding namespace shop', 'latency other than shop',
])('does not put first the names of a namespace left out: %s', async (question) => {
  const s = store(family('a_latency', 300), [])
  const got = await findMetricNames(s.read, question, { namespaces: ['shop'], picked: 'shop' })
  expect(got.words).not.toContain('shop')
  expect(s.asked.flatMap(([, first]) => first ?? [])).toEqual([])
})
