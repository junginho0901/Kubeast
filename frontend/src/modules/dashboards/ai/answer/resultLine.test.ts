import { describe, expect, it } from 'vitest'

import type { PanelResult } from '../../panels/common'
import { resultFacts, spanText } from './resultLine'
import { moreFacts, whyText } from './moreFacts'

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
    expect(f.metric_help).toEqual([{ name: 'a_total', help: 'x'.repeat(80) }, { name: 'b', help: 'B' }])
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
