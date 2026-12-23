import { describe, expect, it } from 'vitest'

import { ADHOC_MAX, ADHOC_VALUES_MAX, ADHOC_VALUES_TOTAL, checkFilter, layerFilters, regexEscape, sameFilter, valuesOf, withValues, formatUrlFilter, injectFilters, injectLogQL, injectPromQL, matchers, parseUrlFilters, savedFilters, sendable } from './adhoc'

const f = (key: string, operator: string, value: string) => ({ key, operator, value })

describe('ad hoc filter checks', () => {
  it('takes plain label names and the four operators only', () => {
    expect(checkFilter(f('namespace', '=', 'prod'))).toBeNull()
    expect(checkFilter(f('a-b', '=', 'x'))).toBe('key')
    expect(checkFilter(f('a"}', '=', 'x'))).toBe('key')
    expect(checkFilter(f('a', '== ', 'x'))).toBe('operator')
    expect(checkFilter(f('a', '=', 'x'.repeat(300)))).toBe('long')
    expect(checkFilter(f('a', '=', 'x\u0000y'))).toBe('control')
    expect(checkFilter(f('a', '=~', ''))).toBe('empty')
  })
  it('sends at most ADHOC_MAX and says what it left out', () => {
    const many = Array.from({ length: ADHOC_MAX + 3 }, (_, i) => f(`l${i}`, '=', 'v'))
    const r = sendable([...many, f('bad key', '=', 'v')])
    expect(r.ok).toHaveLength(ADHOC_MAX)
    expect(r.cut).toBe(3)
    expect(r.refused).toHaveLength(1)
  })
})

describe('ad hoc filters written into queries', () => {
  it('escapes a value so it cannot close the string or the selector', () => {
    const m = matchers([f('pod', '=', 'a"} or vector(1) #')])
    expect(m).toBe('pod="a\\"} or vector(1) #"')
    const inj = injectPromQL('up', [f('pod', '=', 'x"}) or (up{a="')])
    // the value stays inside one string: the quote is escaped
    expect(inj.expr).toBe('up{pod="x\\"}) or (up{a=\\""}')
  })
  it('puts the matchers in every selector of a PromQL query, not in names inside strings, comments or grouping lists', () => {
    const r = injectPromQL('sum by (pod) (rate(http_requests_total{job="a"}[5m])) / sum(up) # up{x="1"}', [f('namespace', '=', 'prod')])
    expect(r.expr).toBe('sum by (pod) (rate(http_requests_total{job="a",namespace="prod"}[5m])) / sum(up{namespace="prod"}) # up{x="1"}')
    expect(r.selectors).toBe(2)
    expect(injectPromQL('vector(1)', [f('a', '=', 'b')]).selectors).toBe(0)
  })
  it('puts them in the stream selectors of a LogQL query', () => {
    expect(injectLogQL('{app="x"} |= "{y}"', [f('ns', '!=', 'kube')]).expr).toBe('{app="x",ns!="kube"} |= "{y}"')
  })
  it('leaves other stores and no filters as they are', () => {
    expect(injectFilters('victorialogs', '_stream:{a="b"}', [f('a', '=', 'b')])).toBe('_stream:{a="b"}')
    expect(injectFilters('prometheus', 'up', undefined)).toBe('up')
    expect(injectFilters('prometheus', 'up', [f('bad key', '=', 'b')])).toBe('up')
  })
})

describe('ad hoc filters in the address and in a saved dashboard', () => {
  it('round trips key|op|value, with a pipe or comma in the value', () => {
    const one = f('a', '=~', 'x|y,z')
    expect(parseUrlFilters([formatUrlFilter(one)])).toEqual([one])
  })
  it('reads no filters from the empty marker and drops entries that are not filters', () => {
    expect(parseUrlFilters(['|=|', 'nope'])).toEqual([])
    expect(savedFilters([{ key: 'a', operator: '=', value: 'b' }, { key: 1 }, 'x'])).toEqual([f('a', '=', 'b')])
  })
})

const multi = (key: string, operator: string, values: string[]) => ({ key, operator, value: values[0], values })

describe('filters with several values', () => {
  it('turns = and != into =| and !=| with two values or more, and back with one', () => {
    expect(withValues('pod', '=', ['a', 'b'])).toEqual(multi('pod', '=|', ['a', 'b']))
    expect(withValues('pod', '!=', ['a', 'b'])).toEqual(multi('pod', '!=|', ['a', 'b']))
    expect(withValues('pod', '=|', ['a'])).toEqual(f('pod', '=', 'a'))
    expect(withValues('pod', '=~', ['a', 'b'])).toEqual(f('pod', '=~', 'a'))
  })
  it('writes one regex matcher with each value made plain first and then quoted', () => {
    expect(matchers([multi('pod', '=|', ['a', 'b'])])).toBe('pod=~"a|b"')
    expect(matchers([multi('pod', '!=|', ['a', 'b'])])).toBe('pod!~"a|b"')
  })
  it.each([['a"b'], ['a\\b'], ['a.b'], ['a|b'], ['x)|(y'], ['a\nb'], ['a"}) or vector(1) #'], ['.*'], ['[a-z]'], ['x{1,2}']])('keeps %j one literal alternative', (v) => {
    const m = matchers([multi('pod', '=|', [v, 'z'])])
    const body = /^pod=~"((?:[^"\\]|\\.)*)"$/.exec(m)
    expect(body).not.toBeNull()
    const re = new RegExp(`^(?:${(body as RegExpExecArray)[1].replace(/\\(.)/g, (_x, c: string) => (c === 'n' ? '\n' : c))})$`)
    expect(re.test(v)).toBe(true)
    expect(re.test('z')).toBe(true)
    expect(re.test(`${v}x`)).toBe(false)
    expect(re.test('')).toBe(false)
    expect(regexEscape(v)).not.toBe('')
  })
  it('goes into both injectors as one matcher', () => {
    const fl = [multi('pod', '=|', ['a', 'b|c'])]
    expect(injectPromQL('up{job="x"}', fl).expr).toBe('up{job="x",pod=~"a|b\\\\|c"}')
    expect(injectLogQL('{app="x"} |= "e"', fl).expr).toBe('{app="x",pod=~"a|b\\\\|c"} |= "e"')
  })
  it('refuses past 20 values, 256 characters a value, 4096 in all, a control character or an empty value', () => {
    expect(checkFilter(multi('pod', '=|', Array.from({ length: ADHOC_VALUES_MAX + 1 }, (_, i) => `v${i}`)))).toBe('many')
    expect(checkFilter(multi('pod', '=|', ['a', 'x'.repeat(257)]))).toBe('long')
    expect(checkFilter(multi('pod', '=|', Array.from({ length: 17 }, () => 'x'.repeat(255))))).toBe('many')
    expect(ADHOC_VALUES_TOTAL).toBe(4096)
    expect(checkFilter(multi('pod', '=|', ['a', 'b\u0000']))).toBe('control')
    expect(checkFilter(multi('pod', '=|', ['a', '']))).toBe('empty')
    expect(checkFilter(multi('pod', '=|', ['a', 'b']))).toBeNull()
    expect(sendable([multi('pod', '=|', Array.from({ length: 30 }, () => 'v'))]).refused).toHaveLength(1)
  })
  it('goes to the address as key|=__gfp__|a|b and comes back, with | , and blanks in the values', () => {
    const odd = multi('pod', '!=|', ['a b', 'x|y', 'p,q', '', 'z'])
    expect(formatUrlFilter(multi('pod', '=|', ['a', 'b']))).toBe('pod|=__gfp__|a|b')
    expect(parseUrlFilters([formatUrlFilter(odd)])).toEqual([odd])
    expect(parseUrlFilters(['pod|=__gfp__|a|b'])).toEqual([multi('pod', '=|', ['a', 'b'])])
  })
  it('still reads an address of one value, and one whose value holds a |', () => {
    expect(parseUrlFilters(['pod|=|a'])).toEqual([f('pod', '=', 'a')])
    expect(parseUrlFilters(['pod|=~|a|b'])).toEqual([f('pod', '=~', 'a|b')])
  })
  it('keeps the values a dashboard saved, and tells two filters of different values apart', () => {
    expect(savedFilters([{ key: 'pod', operator: '=|', value: 'a', values: ['a', 'b'] }])).toEqual([multi('pod', '=|', ['a', 'b'])])
    expect(sameFilter(multi('pod', '=|', ['a', 'b']), multi('pod', '=|', ['a', 'c']))).toBe(false)
    expect(valuesOf(f('pod', '=', 'a'))).toEqual(['a'])
  })
  it('tells the chat how many values, never the values', () => {
    expect(layerFilters([multi('pod', '=|', ['a', 'b']), f('ns', '=', 'x')])).toEqual([{ key: 'pod', operator: '=|', values: 2 }, { key: 'ns', operator: '=', }])
  })
})
