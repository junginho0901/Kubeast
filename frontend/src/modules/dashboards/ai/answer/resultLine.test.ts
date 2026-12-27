import { describe, expect, it } from 'vitest'

import type { PanelResult } from '../../panels/common'
import { mayMiss, resultFacts, spanText } from './resultLine'
import { FACTS_MAX } from '../facts'
import { keptWhy, moreFacts, whyText } from './moreFacts'

const frame = (name: string, ...values: (number | null)[]) => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i), values })
const result = (over: Partial<PanelResult>) => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...over }) as PanelResult

describe('what the card says came back', () => {
  it('counts series and names the one with the largest latest value, in the unit', () => {
    const f = resultFacts({ result: result({ frames: [frame('cart-0', 1, 536870912), frame('cart-1', 9e9, 1024)], moreSeries: 3 }) }, 'bytes')
    expect(f).toMatchObject({ kind: 'series', count: 2, more: 3, top: { name: 'cart-0' } })
    expect(f!.top!.value).toMatch(/512\s?MiB/)
  })

  it('says all zeros, nothing, lines and the store’s error apart', () => {
    expect(resultFacts({ result: result({ frames: [frame('a', 0, 0)] }) }, '')).toMatchObject({ kind: 'zeros', count: 1 })
    expect(resultFacts({ result: result({}) }, '')).toMatchObject({ kind: 'empty' })
    expect(resultFacts({ result: result({ logs: [{} as never, {} as never] }) }, '')).toMatchObject({ kind: 'lines', count: 2 })
    expect(resultFacts({ error: 'parse error' }, '')).toEqual({ kind: 'error', count: 0, more: 0, error: 'parse error' })
    expect(resultFacts({ result: null }, '')).toBeNull()
  })

  it('writes a span in its largest whole unit', () => {
    expect([spanText(3600_000), spanText(5400_000), spanText(7 * 86400_000), spanText(45_000)]).toEqual(['1h', '90m', '7d', '45s'])
  })
})

describe('the facts beside the screen’s own', () => {
  const info = [{ name: 'a_total', type: 'counter', help: 'x'.repeat(200) }, { name: 'b', type: 'unknown', help: 'B' }, { name: 'c', type: 'gauge' }, { name: 'not_sent', type: 'gauge' }]

  it('groups the sent names by kind, keeps unknown ones out, cuts help and keeps only what was sent', () => {
    const f = moreFacts({ result: { ref: 'A', rows: 0 } }, { names: ['a_total', 'b', 'c'], info, madeFrom: 'errors', tried: ['q1', 'q2', 'q3'], why: 'app = shop: 0' })
    expect(f.metric_kinds).toEqual({ counter: ['a_total'], gauge: ['c'] })
    expect(f.metric_help).toEqual([{ name: 'a_total', help: 'x'.repeat(200) }, { name: 'b', help: 'B' }])
    expect(f).toMatchObject({ made_from: 'errors', tried: ['q2', 'q3'], result: { ref: 'A', rows: 0, why: 'app = shop: 0' } })
  })

  it('adds nothing where nothing is known', () => {
    expect(moreFacts({ time_zone: 'UTC' }, { names: [], why: 'x' })).toEqual({ time_zone: 'UTC' })
  })

  it('words a verdict of "Why is it empty?"', () => {
    expect(whyText({ kind: 'noValue', condition: 'app="shop"', label: 'app', values: ['web'], fixes: [] })).toBe('app="shop" matches nothing. Values of app there are: web')
    expect(whyText({ kind: 'unknown' })).toBe('')
  })
})

describe('the line says no more than the read showed', () => {
  const read = (over: Record<string, unknown>) => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...over }) as never
  const one = (...values: (number | null)[]) => ({ refId: 'A', name: 'a', labels: {}, times: values.map((_, i) => i), values })

  it.each([
    ['a store that did not answer', { result: read({}), unavailable: true }, { kind: 'unavailable' }],
    ['a cancelled read', { result: read({ frames: [one(1)] }), cancelled: true }, { kind: 'cancelled' }],
    ['a refusal of the console’s', { error: 'no', refused: true }, { kind: 'refused' }],
    ['metrics outside the person’s Namespaces', { result: read({ outOfScope: ['m'] }) }, { kind: 'outOfScope', names: 'm' }],
    ['hidden spans', { result: read({ traces: [], hiddenSpans: 2 }) }, { kind: 'hidden' }],
    ['points with no number', { result: read({ frames: [one(null, null)] }) }, { kind: 'nonumber', count: 1 }],
    ['an answer in part with nothing', { result: read({ warnings: ['partial response: a store is down'] }) }, { kind: 'empty', partial: true }],
    ['zeros of an answer in part', { result: read({ frames: [one(0)], warnings: ['partial response'] }) }, { kind: 'zeros', partial: true }],
    ['a search at its limit', { result: read({ traces: [{}, {}], search: { limit: 2 } }) }, { kind: 'traces', atLimit: true }],
  ])('%s', (_, given, want) => {
    expect(resultFacts(given, '')).toMatchObject(want)
  })

  it('takes PromQL’s own remarks for no part answer, and says a span that is no whole unit in two', () => {
    expect(resultFacts({ result: read({ frames: [one(1)], warnings: ['PromQL info: x'] }) }, '')).not.toHaveProperty('partial')
    expect(spanText(25_987_000)).toBe('7h 13m')
  })
})

describe('what of the facts goes when they are too long', () => {
  const names = Array.from({ length: 200 }, (_, i) => `metric_${'n'.repeat(70)}_${i}`)

  it('drops helps, then kind names from the end, then the older queries tried, and keeps the words', () => {
    const info = names.map((name) => ({ name, type: 'counter', help: 'h'.repeat(900) }))
    const f = moreFacts({}, { names, info, madeFrom: 'errors', tried: ['a'.repeat(900), 'b'.repeat(900)] })
    expect(new TextEncoder().encode(JSON.stringify(f)).length).toBeLessThanOrEqual(FACTS_MAX)
    expect(f).toMatchObject({ made_from: 'errors', tried: ['a'.repeat(900), 'b'.repeat(900)] })
    expect(f.metric_help).toBeUndefined()
    expect(f.metric_kinds?.counter?.[0]).toBe(names[0])
    expect(f.metric_kinds?.counter?.length).toBeLessThan(200)
  })

  it('sends a help of a thousand letters and none longer, mixes a name whose types differ and leaves out one whose helps do', () => {
    const f = moreFacts({}, { names: ['a', 'b', 'c'], info: [{ name: 'a', help: 'x'.repeat(1001) }, { name: 'b', type: 'gauge', types_differ: true }, { name: 'c', help: 'C', help_differs: true }] })
    expect(f.metric_help).toBeUndefined()
    expect(f.metric_kinds).toEqual({ mixed: ['b'] })
    expect(moreFacts({}, { names: ['a'], info: [{ name: 'a', help: 'x'.repeat(1000) }] }).metric_help).toHaveLength(1)
  })

  it('takes a kept "Why is it empty?" only of the store, Namespace and time of the query', () => {
    const at = (ms: number) => new Date(ms).toISOString()
    const client = { getQueriesData: () => [[['dashboards', 'why-conditions', 'c1', 'prod', 'ns', '', 'prometheus', 'up', at(0), at(3_600_000)], { kind: 'together' }]] } as never
    const of = { source: 'prod', namespace: 'ns', fromMs: 0, toMs: 3_600_000 }
    expect(keptWhy(client, 'c1', 'up', of)).not.toBe('')
    expect([{ source: '' }, { namespace: 'other' }, { fromMs: 86_400_000, toMs: 90_000_000 }].map((o) => keptWhy(client, 'c1', 'up', { ...of, ...o }))).toEqual(['', '', ''])
  })
})

describe('a verdict too long to send loses whole items, never a part of one', () => {
  const long = 'x'.repeat(1200)
  const noValue = (values: string[], condition = 'token="a"') => whyText({ kind: 'noValue', condition, label: 'token', values, fixes: [] })

  it('leaves a value that does not fit, and the sentence about values when none does', () => {
    expect(noValue([long])).toBe('token="a" matches nothing')
    expect(noValue(['web', long])).toBe('token="a" matches nothing. Values of token there are: web and 1 more')
    expect(noValue([long, 'web'])).toBe('token="a" matches nothing')
  })

  it('names a long condition by its label, and sends no verdict it cannot name', () => {
    expect(noValue(['web'], `token="${long}"`)).toBe('a condition on token matches nothing. Values of token there are: web')
    expect(whyText({ kind: 'noSeries', selector: long } as never)).toBe('')
    expect(whyText({ kind: 'filters', filters: ['| a', long] } as never)).toBe('lines exist, none is left after | a and 1 more')
  })

  it('sends no why longer than a thousand letters', () => {
    const facts = { result: { ref: 'A', rows: 0 } }
    expect(moreFacts(facts, { names: [], why: long }).result).not.toHaveProperty('why')
    expect(moreFacts(facts, { names: [], why: 'x'.repeat(1000) }).result?.why).toHaveLength(1000)
  })
})

describe('a warning, and an answer with a part missing', () => {
  const read = (over: Record<string, unknown>) => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...over }) as never
  const zero = { refId: 'A', name: 'a', labels: {}, times: [0], values: [0] }

  it('says in part only where the store says so', () => {
    const facts = resultFacts({ result: read({ frames: [zero], warnings: ['this metrics store is a Service: the setting is not applied'] }) }, '')
    expect(facts).toMatchObject({ warned: true })
    expect(facts).not.toHaveProperty('partial')
  })

  it('says neither nothing nor zeros of a query whose rows may be what is missing', () => {
    expect(resultFacts({ result: read({}), gap: true }, '')).toBeNull()
    expect(resultFacts({ result: read({ frames: [zero] }), gap: true }, '')).toBeNull()
  })
})

describe('nothing back, with a warning', () => {
  const read = (warnings: string[]) => resultFacts({ result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false, warnings } as never }, '')

  it('does not say nothing matched where series may be missing', () => {
    for (const w of ['No StoreAPIs matched for this query', 'receive series from Addr: x: rpc error: code = Unavailable']) expect(read([w])).toMatchObject({ kind: 'empty', missing: true })
    for (const w of ['PromQL warning: x', 'this metrics store is a Service with a cluster value or a tenant']) expect(read([w])).not.toHaveProperty('missing')
    expect(mayMiss(['No StoreAPIs matched for this query'])).toBe(true)
  })
})
