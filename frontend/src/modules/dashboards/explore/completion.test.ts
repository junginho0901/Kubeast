import { describe, expect, it } from 'vitest'

import {
  DURATIONS, PROMQL_AGGREGATIONS, PROMQL_FUNCTIONS, PROMQL_KEYWORDS, applySuggestion, contextAt, fit, languageWords, opensBy, rank, valueText,
  type CompletionContext, type QueryStore, type Suggestion,
} from './completion'

// What Explore's query box offers at the caret: '|' marks the caret in each case, or '‸' where the query itself holds
// a '|' (a LogQL pipeline).
const markOf = (marked: string) => (marked.includes('‸') ? '‸' : '|')
const at = (store: QueryStore, marked: string) => {
  const caret = marked.indexOf(markOf(marked))
  const text = marked.slice(0, caret) + marked.slice(caret + 1)
  return { text, caret, ctx: contextAt(store, text, caret) }
}
const prom = (marked: string) => at('prometheus', marked).ctx
const loki = (marked: string) => at('loki', marked).ctx
const pick = (store: QueryStore, marked: string, s: Suggestion) => {
  const { text, ctx } = at(store, marked)
  const out = applySuggestion(text, ctx as CompletionContext, s)
  return out.text.slice(0, out.caret) + markOf(marked) + out.text.slice(out.caret)
}

describe('the context at the caret', () => {
  it('reads a word outside selectors as a metric, a function or a keyword', () => {
    expect(prom('rat|')).toEqual({ kind: 'metric', prefix: 'rat', from: 0, to: 3 })
    expect(prom('sum(rate(http_req|uests_total[5m]))')).toMatchObject({ kind: 'metric', prefix: 'http_req', from: 9, to: 28 })
    expect(prom('up / on|')).toMatchObject({ kind: 'metric', prefix: 'on' })
    expect(prom('|')).toMatchObject({ kind: 'metric', prefix: '' })
  })

  it('reads a label name, with the metric the selector is of', () => {
    expect(prom('http_requests_total{|')).toEqual({ kind: 'labelName', prefix: '', from: 20, to: 20, metric: 'http_requests_total' })
    expect(prom('http_requests_total{code="200", met|')).toMatchObject({ kind: 'labelName', prefix: 'met', metric: 'http_requests_total' })
    expect(prom('{jo|')).toMatchObject({ kind: 'labelName', prefix: 'jo', metric: undefined })
    // a function's name before the brace is no metric
    expect(prom('rate {|')).toMatchObject({ kind: 'labelName', metric: undefined })
  })

  it('reads a label value in its string, the rest of the value to its closing quote', () => {
    expect(prom('up{job="api|-server"}')).toEqual({
      kind: 'labelValue', prefix: 'api', from: 8, to: 18, label: 'job', op: '=', quote: '"', closed: true, metric: 'up',
    })
    expect(prom('up{a="x,y", namespace=~"we|')).toMatchObject({ kind: 'labelValue', prefix: 'we', label: 'namespace', op: '=~', closed: false })
    expect(prom('up{job=|}')).toMatchObject({ kind: 'labelValue', prefix: '', quote: '', label: 'job' })
    expect(prom('up{job="a\\"b|"}')).toMatchObject({ kind: 'labelValue', prefix: 'a"b' })
  })

  it('reads a range, a grouping and nothing in numbers, strings of no selector or comments', () => {
    expect(prom('rate(up[|')).toMatchObject({ kind: 'duration', prefix: '' })
    expect(prom('rate(up[$__r|])')).toMatchObject({ kind: 'duration', prefix: '$__r', to: 12 })
    expect(prom('sum by (|')).toMatchObject({ kind: 'grouping', prefix: '' })
    expect(prom('sum(up) without (job, inst|')).toMatchObject({ kind: 'grouping', prefix: 'inst' })
    expect(prom('up > 10|')).toBeNull()
    expect(prom('label_replace(up, "dst|')).toBeNull()
    expect(prom('up # a note on rat|')).toBeNull()
    expect(prom('up # note\nra|')).toMatchObject({ kind: 'metric', prefix: 'ra' })
    expect(prom('up{job="a"} offset 5m and $foo|')).toBeNull()
  })

  it('reads LogQL: labels and values in the stream selector, a stage after it', () => {
    expect(loki('{|')).toMatchObject({ kind: 'labelName', prefix: '' })
    expect(loki('{namespace="web", ap|')).toMatchObject({ kind: 'labelName', prefix: 'ap' })
    expect(loki('{namespace=~"we|"}')).toMatchObject({ kind: 'labelValue', label: 'namespace', op: '=~', prefix: 'we', closed: true })
    expect(loki('{app="web"} |')).toMatchObject({ kind: 'logStage', prefix: '' })
    expect(loki('{app="web"} |= "x" | js‸')).toBeNull()
    expect(loki('{app="web"} |= "x" |‸')).toMatchObject({ kind: 'logStage', prefix: '|', from: 19, to: 20 })
    expect(loki('{app="web"} |= "err‸')).toBeNull()
    expect(loki('rat|')).toBeNull()
  })
})

describe('when the list opens by itself', () => {
  it('opens on a word begun and on the marks that open a place, not on a space', () => {
    expect(opensBy(prom('r|'), 'r')).toBe(true)
    expect(opensBy(prom('up{|'), '{')).toBe(true)
    expect(opensBy(prom('up{job="|'), '"')).toBe(true)
    expect(opensBy(prom('rate(up[|'), '[')).toBe(true)
    expect(opensBy(prom('sum by (|'), '(')).toBe(true)
    expect(opensBy(loki('{a="b"} |'), ' ')).toBe(false)
    expect(opensBy(loki('{a="b"} |‸'), '|')).toBe(true)
    expect(opensBy(prom('up |'), ' ')).toBe(false)
    expect(opensBy(null, 'x')).toBe(false)
  })
})

describe('the words of the language', () => {
  it("are Prometheus's own without the experimental ones its parser refuses", () => {
    const experimental = ['info', 'limitk', 'limit_ratio', 'sort_by_label', 'sort_by_label_desc', 'double_exponential_smoothing', 'mad_over_time', 'ts_of_max_over_time', 'smoothed', 'anchored', 'fill']
    const all = [...PROMQL_FUNCTIONS, ...PROMQL_AGGREGATIONS, ...PROMQL_KEYWORDS]
    expect(all.filter((w) => experimental.includes(w))).toEqual([])
    expect(PROMQL_FUNCTIONS).toHaveLength(73)
    expect([...PROMQL_FUNCTIONS].sort()).toEqual(PROMQL_FUNCTIONS)
    expect(new Set(all).size).toBe(all.length)
    expect(DURATIONS.slice(0, 3)).toEqual(['$__rate_interval', '$__interval', '$__range'])
  })

  it('ranks the same word first, then words beginning with it, the language before the store, then words holding it', () => {
    const items: Suggestion[] = [
      { kind: 'metric', label: 'migration_rate_total', insert: 'migration_rate_total' },
      { kind: 'metric', label: 'rate_limit_hits', insert: 'rate_limit_hits' },
      ...languageWords('prometheus', prom('rate|') as CompletionContext),
    ]
    expect(rank(items, 'rate').map((s) => s.label)).toEqual(['rate', 'rate_limit_hits', 'irate', 'migration_rate_total'])
    expect(rank(items, 'RAT').map((s) => s.label).slice(0, 2)).toEqual(['rate', 'rate_limit_hits'])
    expect(fit('abc', '')).toBe(1)
    expect(fit('abc', 'x')).toBe(-1)
    expect(rank(Array.from({ length: 80 }, (_, i) => ({ kind: 'value', label: `v${i}`, insert: `v${i}` })), 'v')).toHaveLength(50)
  })

  it('gives no PromQL words to LogQL, and its stages after a selector', () => {
    expect(languageWords('loki', { kind: 'metric', prefix: '', from: 0, to: 0 })).toEqual([])
    expect(languageWords('loki', loki('{a="b"} |') as CompletionContext).map((s) => s.label)).toContain('| json')
  })
})

describe('taking a suggestion', () => {
  it('writes a function with its parentheses and the caret inside them, or keeps a parenthesis already there', () => {
    const rate: Suggestion = { kind: 'function', label: 'rate', insert: 'rate()', caret: 5 }
    expect(pick('prometheus', 'sum(ra|)', rate)).toBe('sum(rate(|))')
    expect(pick('prometheus', 'ra|(up[5m])', rate)).toBe('rate|(up[5m])')
  })

  it('writes a label name with its operator and quotes, the caret between them, unless an operator follows', () => {
    const job: Suggestion = { kind: 'label', label: 'job', insert: 'job' }
    expect(pick('prometheus', 'up{j|', job)).toBe('up{job="|"')
    expect(pick('prometheus', 'up{j|ob="api"}', job)).toBe('up{job|="api"}')
    expect(pick('prometheus', 'sum by (j|', job)).toBe('sum by (job|')
  })

  it('writes a value escaped for its string and for a regex operator, the caret past its closing quote', () => {
    const v = (insert: string): Suggestion => ({ kind: 'value', label: insert, insert })
    expect(pick('prometheus', 'up{job="ap|i"}', v('api-server'))).toBe('up{job="api-server"|}')
    expect(pick('prometheus', 'up{job=|}', v('a"b'))).toBe('up{job="a\\"b"|}')
    expect(pick('prometheus', 'up{pod=~"w|', v('web.1'))).toBe('up{pod=~"web\\\\.1|')
    expect(pick('loki', '{app=`x|`}', v('a\\b'))).toBe('{app=`a\\b`|}')
    expect(valueText('x', '=', "'")).toBe('x')
    expect(valueText("it's", '!=', "'")).toBe("it\\'s")
  })

  it('replaces the whole word at the caret, and a duration within its brackets', () => {
    expect(pick('prometheus', 'rate(http_r|eq[5m])', { kind: 'metric', label: 'http_requests_total', insert: 'http_requests_total' })).toBe('rate(http_requests_total|[5m])')
    expect(pick('prometheus', 'rate(up[$__r|])', { kind: 'duration', label: '$__rate_interval', insert: '$__rate_interval' })).toBe('rate(up[$__rate_interval|])')
    expect(pick('loki', '{a="b"} |', { kind: 'stage', label: '|= ""', insert: '|= ""', caret: 4 })).toBe('{a="b"} |= "|"')
  })
})
