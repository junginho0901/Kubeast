import { describe, expect, it } from 'vitest'

import { injectPromQL, type AdhocFilter } from './adhoc'
import { firstSelector, judged, keeps, whySince, whyFilters, WHY_VALUES_SHOWN, type LabelRead, type ReadLabel } from './whyFilters'

const f = (key: string, operator: string, value: string, values?: string[]): AdhocFilter => ({ key, operator, value, ...(values ? { values } : {}) })

/** A store of one metric: each series is a label set; a read answers the values of a label over the series the selector's matchers keep. */
function store(series: Record<string, string>[], opts: { cap?: number; none?: boolean } = {}) {
  const reads: Array<{ label: string; selector: string }> = []
  const read: ReadLabel = async (label, selector): Promise<LabelRead> => {
    reads.push({ label, selector })
    if (opts.none) return { available: false }
    // a label a series lacks reads as the empty text, as the store reads it
    const matchers = [...selector.matchAll(/(\w+)(=~|!~|!=|=)"([^"]*)"/g)]
    const kept = series.filter((s) => matchers.every(([, k, op, v]) => (op.endsWith('~') ? new RegExp(`^(?:${v})$`).test(s[k] ?? '') : (s[k] ?? '') === v) === !op.startsWith('!')))
    const all = [...new Set(kept.flatMap((s) => (label === '__name__' ? [s.__name__] : s[label] !== undefined ? [s[label]] : [])))]
    const cap = opts.cap ?? 1000
    return { available: true, values: all.slice(0, cap), truncated: all.length > cap }
  }
  return { read, reads }
}
const S = [
  { __name__: 'up', job: 'api', env: 'prod', pod: 'p1' },
  { __name__: 'up', job: 'api', env: 'dev', pod: 'p2' },
  { __name__: 'up', job: 'web', env: 'prod', pod: 'p3' },
]

describe('firstSelector: the first selector of a query before the filters were written into it', () => {
  it('takes the name and its own matchers', () => {
    const filters = [f('env', '=', 'prod')]
    for (const expr of ['up', 'up{job="api"}', 'sum(rate(up{job="api"}[5m])) by (pod)', 'sum by (pod) (up)']) {
      const injected = injectPromQL(expr, filters).expr
      const got = firstSelector(injected, filters)
      expect(got).toBe(expr.includes('{job="api"}') ? 'up{job="api"}' : 'up')
    }
  })

  it('a bare label block has no name', () => {
    const filters = [f('env', '=', 'prod')]
    expect(firstSelector(injectPromQL('{job="api"}', filters).expr, filters)).toBe('{job="api"}')
  })

  it('is none for a query with no selector, or when no filter is sent', () => {
    const filters = [f('env', '=', 'prod')]
    expect(firstSelector(injectPromQL('vector(1)', filters).expr, filters)).toBeNull()
    expect(firstSelector('up', [f('bad key', '=', 'x')])).toBeNull()
  })

  it('holds a value with braces and quotes', () => {
    const filters = [f('env', '=', 'a{b}"c')]
    expect(firstSelector(injectPromQL('up', filters).expr, filters)).toBe('up')
  })
})

describe('whyFilters: which filter leaves the panel empty', () => {
  it('a label the metric lacks', async () => {
    const { read } = store(S)
    expect(await whyFilters('up', [f('region', '=', 'x')], read)).toEqual({ kind: 'labelMissing', key: 'region' })
  })

  it('a label whose values do not hold the filter, with at most five of its values', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ __name__: 'up', zone: `z${i}` }))
    const { read } = store(many)
    const filter = f('zone', '=', 'nowhere')
    const got = await whyFilters('up', [filter], read)
    expect(got).toEqual({ kind: 'noMatch', key: 'zone', filter, values: ['z0', 'z1', 'z2', 'z3', 'z4'] })
    expect(WHY_VALUES_SHOWN).toBe(5)
  })

  it('each filter keeps something alone but all of them keep nothing', async () => {
    const { read } = store(S)
    expect(await whyFilters('up', [f('job', '=', 'web'), f('env', '=', 'dev')], read)).toEqual({ kind: 'together' })
  })

  it('filters that keep something together are not the reason: the panel is empty for its own sake (up == 0 with everything up)', async () => {
    const { read, reads } = store(S)
    expect(await whyFilters('up', [f('job', '=', 'api'), f('env', '=', 'prod')], read)).toEqual({ kind: 'none' })
    // the last read is the selector with every filter written into it
    expect(reads[reads.length - 1].selector).toContain('job="api"')
    expect(reads[reads.length - 1].selector).toContain('env="prod"')
  })

  it('a store that cannot answer the read with every filter judges nothing', async () => {
    let n = 0
    const read: ReadLabel = async () => (++n > 2 ? { available: false } : { available: true, values: ['api', 'web'] })
    expect(await whyFilters('up', [f('job', '=', 'api'), f('env', '=', 'web')], read)).toEqual({ kind: 'none' })
  })

  it('one filter that keeps something is not the reason', async () => {
    const { read } = store(S)
    expect(await whyFilters('up', [f('env', '=', 'prod')], read)).toEqual({ kind: 'none' })
  })

  it('the metric itself being empty is not the filters\' doing', async () => {
    const { read, reads } = store([])
    expect(await whyFilters('up', [f('env', '=', 'prod')], read)).toEqual({ kind: 'none' })
    expect(reads.map((r) => r.label)).toEqual(['env', '__name__'])
  })

  it('a store that is not there judges nothing', async () => {
    const { read } = store(S, { none: true })
    expect(await whyFilters('up', [f('env', '=', 'prod')], read)).toEqual({ kind: 'none' })
  })

  it('judges the operators as the store reads them: a regex whole, a missing label as empty, one of, none of', async () => {
    const { read } = store(S)
    expect((await whyFilters('up', [f('env', '=~', 'pro')], read)).kind).toBe('noMatch')
    expect((await whyFilters('up', [f('env', '=~', 'pro.*')], read)).kind).toBe('none')
    expect((await whyFilters('up', [f('region', '!=', 'x')], read)).kind).toBe('none')
    expect((await whyFilters('up', [f('env', '=|', 'x', ['x', 'y'])], read)).kind).toBe('noMatch')
    expect((await whyFilters('up', [f('env', '!=|', 'prod', ['prod', 'dev'])], read)).kind).toBe('noMatch')
    expect((await whyFilters('up', [f('job', '!~', 'api|web')], read)).kind).toBe('noMatch')
  })

  it('a regex this browser does not read is asked of the store, never said to match', async () => {
    const f = [{ key: 'job', operator: '=~', value: '(?i)nope' }, { key: 'ns', operator: '=', value: 'a' }] as AdhocFilter[]
    const read = async (label: string, selector: string) => ({ available: true, values: selector.includes('nope') ? [] : label === 'ns' ? ['a'] : ['shop'] })
    expect(await whyFilters('x_total', f, read)).toEqual({ kind: 'noMatch', key: 'job', filter: f[0], values: ['shop'] })
    const good = async (label: string, selector: string) => ({ available: true, values: selector.includes('ns="a"') ? [] : label === 'ns' ? ['a'] : ['Shop'] })
    expect(await whyFilters('x_total', [{ ...f[0], value: '(?i)shop' }, f[1]] as AdhocFilter[], good)).toEqual({ kind: 'together' })
  })

  it('reads one label key at a time, each key once, at most eight, in order, and last the selector with every filter', async () => {
    const { read, reads } = store(S)
    const filters = [f('job', '=', 'api'), f('job', '!=', 'web'), f('env', '=', 'prod'), f('pod', '!=', 'zz')]
    await whyFilters('up', filters, read)
    expect(reads.map((r) => r.label)).toEqual(['job', 'env', 'pod', '__name__'])
    const wide = Array.from({ length: 12 }, (_, i) => f(`k${i}`, '=', 'v'))
    const again = store([{ __name__: 'up', ...Object.fromEntries(wide.map((w) => [w.key, 'v'])) }])
    await whyFilters('up', wide, again.read)
    // eight keys, then the one read with every filter written in
    expect(again.reads).toHaveLength(9)
  })

  it('a cut list that lacks the value is settled by one read of the selector with that filter alone', async () => {
    const series = Array.from({ length: 30 }, (_, i) => ({ __name__: 'up', zone: `z${String(i).padStart(2, '0')}` }))
    const { read, reads } = store(series, { cap: 5 })
    // z29 is not in the first five but exists: the filter is not blamed
    expect(await whyFilters('up', [f('zone', '=', 'z29')], read)).toEqual({ kind: 'none' })
    expect(reads).toHaveLength(2)
    expect(reads[1].selector).toBe(injectPromQL('up', [f('zone', '=', 'z29')]).expr)
    // a value that does not exist is blamed after the same extra read
    const second = store(series, { cap: 5 })
    expect((await whyFilters('up', [f('zone', '=', 'nope')], second.read)).kind).toBe('noMatch')
    expect(second.reads).toHaveLength(2)
  })

  it('never says "no value" from a cut list without that read', async () => {
    const series = Array.from({ length: 30 }, (_, i) => ({ __name__: 'up', zone: `z${i}` }))
    const { read, reads } = store(series, { cap: 5 })
    await whyFilters('up', [f('zone', '=', 'z20')], read)
    expect(reads.length).toBeGreaterThan(1)
  })

  it('passes a failed read on', async () => {
    const read: ReadLabel = async () => { throw new Error('refused') }
    await expect(whyFilters('up', [f('env', '=', 'prod')], read)).rejects.toThrow('refused')
  })
})

describe('whySince: how far back the label reads look', () => {
  const now = Date.parse('2026-12-20T12:00:30Z')
  it('is the length of a range that ends now, in whole minutes', () => {
    expect(whySince(now - 3_600_000, now, now)).toBe('3600s')
  })
  it('reaches from the start of a range that ended in the past to now', () => {
    const from = now - 7 * 86_400_000
    expect(whySince(from, from + 3_600_000, now)).toBe(`${7 * 86_400}s`)
  })
  it('is at least a minute', () => {
    expect(whySince(now - 5_000, now, now)).toBe('60s')
  })
})

describe('a regex the browser would read another way than the store', () => {
  it('is not judged, and a Unicode class is read as the store reads it', () => {
    for (const value of ['[^[:space:]]+', '[a-z[:digit:]]+', '\\Acart\\z', '\\Qcart\\E']) {
      expect(judged(f('app', '=~', value)), value).toBe(false)
      expect(keeps(f('app', '=~', value), 'cart'), value).toBe(true)
    }
    expect(judged(f('app', '=~', '\\p{L}+'))).toBe(true)
    expect(keeps(f('app', '=~', '\\p{L}+'), 'cart')).toBe(true)
  })

  it('costs one read alone for one such filter, however many there are, and claims nothing of the others', async () => {
    const reads: string[] = []
    const read: ReadLabel = async (label, selector) => {
      reads.push(`${label} ${selector}`)
      return { available: true, values: ['shop'] }
    }
    const filters = ['a', 'b', 'c'].map((key) => f(key, '=~', '(?i)shop'))
    expect(await whyFilters('x_total', filters, read)).toEqual({ kind: 'none' })
    expect(reads).toHaveLength(4)
  })
})

describe('punctuation escapes and empty brackets', () => {
  const re = (value: string) => ({ key: 'app', operator: '=~', value })
  it('judges a backslash before punctuation as the store reads it', () => {
    for (const [value, name] of [['shop\\-api|shop\\-web', 'shop-api'], ['a\\_b', 'a_b'], ['a\\:b\\@c\\ d', 'a:b@c d'], ['[a\\-z]+', 'a-z'], ['a\\\\-b', 'a\\-b']]) {
      expect(judged(re(value)), value).toBe(true)
      expect(keeps(re(value), name), value).toBe(true)
    }
    expect(keeps(re('shop\\-api'), 'pay')).toBe(false)
  })

  it('does not judge a bracket that starts with `]`, which this browser reads as an empty class', () => {
    for (const value of ['[^][]+', '.*[][].*', '[]a-z[]+']) expect(judged(re(value)), value).toBe(false)
    expect(judged(re('[\\d]+'))).toBe(true)
  })
})

describe('a filter whose own read is not answered', () => {
  it('is never followed by "together"', async () => {
    const read = async (label: string, selector: string) => {
      if (selector === 'up') return { available: true, values: ['x'], truncated: true }
      if (selector.includes('a="1"') && !selector.includes('b="2"')) return { available: false }
      return { available: true, values: selector.includes('a="1"') ? [] : [label] }
    }
    expect(await whyFilters('up', [{ key: 'a', operator: '=', value: '1' }, { key: 'b', operator: '=', value: '2' }], read)).toEqual({ kind: 'none' })
  })
})
