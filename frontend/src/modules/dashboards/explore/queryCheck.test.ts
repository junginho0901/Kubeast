import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import pkg from '../../../../package.json'
import { CHECK_MAX_CHARS, argumentsOf, checkLoaded, checkQuery, loadParser, maskVariables, pairProblems, signatureAt, signatureView } from './queryCheck'

describe('maskVariables', () => {
  it('keeps the length and puts a duration in a range and a word elsewhere', () => {
    const text = 'rate(x[$__rate_interval]) + $metric{ns="$ns", a=~"${v:regex}"} + [[w:csv]]'
    const out = maskVariables(text)
    expect(out.length).toBe(text.length)
    expect(out).toContain('[1s')
    expect(out).toContain('"$ns"')
    expect(out).not.toContain('$metric')
  })
})

describe('variables in the places a value or a number stands', () => {
  it('keep the length whatever replaces them', () => {
    for (const [text, lang] of [
      ['{ .ns = $ns }', 'traceql'], ['{ duration > $d }', 'traceql'], ['{ } | topk($k)', 'traceql'],
      ['{a="b"} | status >= $code', 'logql'], ['topk($k, rate({a="b"}[5m]))', 'logql'], ['up offset $off', 'promql'],
      ['up offset ${off:text}', 'promql'], ['{ .ns = [[ns:raw]] }', 'traceql'],
    ] as const) expect(maskVariables(text, lang).length, text).toBe(text.length)
  })

  it('are no error', async () => {
    for (const [text, lang] of [
      ['{ .ns = $ns }', 'traceql'], ['{ span.http.status_code = $code }', 'traceql'], ['{ duration > $d }', 'traceql'],
      ['{ .ns = ${ns:raw} }', 'traceql'], ['{ .ns = [[ns]] }', 'traceql'], ['{ span.$attr = "x" }', 'traceql'],
      ['{ } | topk($k)', 'traceql'],
      ['{job="a"} | status >= $code', 'logql'], ['topk($k, sum by (a) (rate({job="a"}[5m])))', 'logql'],
      ['up offset $off', 'promql'], ['up offset ${off}', 'promql'], ['[[metric]]{job="a"}', 'promql'], ['rate(x[[[range]]])', 'promql'],
    ] as const) {
      expect(checkQuery(text, await loadParser(lang), lang), text).toEqual([])
    }
  })

  it('leave a [[variable]] out of the range brackets', () => {
    expect(maskVariables('[[metric]]{job="a"}')).toBe('v_________{job="a"}')
  })
})

describe('variables after an arithmetic operator, in quantile_over_time and after a comment', () => {
  it('are no error', async () => {
    for (const [text, lang] of [
      ['rate({a="b"}[5m]) * $factor', 'logql'], ['rate({a="b"}[5m]) / $d', 'logql'], ['rate({a="b"}[5m]) + $x - $y % $z', 'logql'],
      ['rate(x[5m]) * $factor', 'promql'], ['quantile_over_time($q, {a="b"} | unwrap n [5m])', 'logql'],
      ["up # it's\nand on() vector($n)", 'promql'], ["rate({a=\"b\"}[5m]) # it's\n * $f", 'logql'],
    ] as const) {
      expect(checkQuery(text, await loadParser(lang), lang), text).toEqual([])
      expect(maskVariables(text, lang).length, text).toBe(text.length)
    }
  })
})

describe('comments', () => {
  it('hide a quote in a PromQL comment from the pair check', () => {
    expect(pairProblems("up # it's up")).toEqual([])
    expect(pairProblems("up\n# it's\n sum(")).toMatchObject([{ key: 'unclosed' }])
    expect(pairProblems("_msg:it's", 'logsql')).toMatchObject([{ key: 'quote' }])
  })
})

describe('the parsers', () => {
  it('check PromQL', async () => {
    const p = await loadParser('promql')
    expect(checkQuery('sum(rate(x[5m])', p)).toHaveLength(1)
    expect(checkQuery('rate(x[$__rate_interval])', p)).toEqual([])
    expect(checkQuery('sum by (job) (rate(x{ns="$ns"}[$__interval]))', p)).toEqual([])
    expect(checkQuery('foo_bar(up)', p)).toHaveLength(1)
    expect(checkQuery('up +', p)).toHaveLength(1)
    expect(checkQuery('', p)).toEqual([])
  })

  it('check LogQL', async () => {
    const p = await loadParser('logql')
    expect(checkQuery('{job="a"} |= "x" | json', p, 'logql')).toEqual([])
    expect(checkQuery('rate({job="a"}[$__auto])', p, 'logql')).toEqual([])
    expect(checkQuery('{job="a"} |= | json', p, 'logql')).toHaveLength(1)
  })

  it('check TraceQL', async () => {
    const p = await loadParser('traceql')
    expect(checkQuery('{ span.http.status_code = 500 }', p, 'traceql')).toEqual([])
    expect(checkQuery('{ .a = }', p, 'traceql')).toHaveLength(1)
  })

  it('check only pairs for LogsQL', () => {
    expect(checkQuery('_msg:"a', null, 'logsql')).toMatchObject([{ key: 'quote' }])
    expect(checkQuery('_msg:"a" | stats count()', null, 'logsql')).toEqual([])
  })

  it('give a width to an error at the end', async () => {
    const p = await loadParser('promql')
    const [problem] = checkQuery('up +', p)
    expect(problem.to).toBeGreaterThan(problem.from)
    expect(problem.to).toBeLessThanOrEqual(4)
  })

  it('leave a query past the limit alone', async () => {
    const p = await loadParser('promql')
    expect(checkQuery('('.repeat(CHECK_MAX_CHARS + 1), p)).toEqual([])
  })

  it('are read without waiting once loaded', async () => {
    await loadParser('promql')
    expect(checkLoaded('prometheus', 'sum(')).toHaveLength(1)
    expect(checkLoaded('victorialogs', '"a')).toHaveLength(1)
  })
})

describe('pairProblems', () => {
  it('names the bracket', () => {
    expect(pairProblems('sum(a')[0]).toMatchObject({ key: 'unclosed', params: { open: '(', close: ')' } })
    expect(pairProblems('a)')[0]).toMatchObject({ key: 'unmatched' })
    expect(pairProblems('{a="(" }')).toEqual([])
  })
})

describe('signatureAt', () => {
  it('finds the call and the argument', () => {
    expect(signatureAt('histogram_quantile(0.9, sum(rate(x[5m])) by (le))', 20)).toEqual({ name: 'histogram_quantile', index: 0 })
    expect(signatureAt('histogram_quantile(0.9, ', 24)).toEqual({ name: 'histogram_quantile', index: 1 })
    expect(signatureAt('label_replace(up, "a", "b", ', 27)).toEqual({ name: 'label_replace', index: 3 })
    expect(signatureAt('up', 2)).toBeNull()
    expect(signatureAt('foo(', 4)).toBeNull()
  })

  it('does not count a comma in a string or a range', () => {
    expect(signatureAt('label_join(up, ",", ', 20)?.index).toBe(2)
  })

  it('draws the label with the active argument', () => {
    const v = signatureView({ name: 'topk', index: 1 })
    expect(v).toEqual({ label: 'topk(k scalar, v instant-vector)', parameters: ['k scalar', 'v instant-vector'], active: 1 })
    expect(argumentsOf('rate')).toEqual(['v range-vector'])
  })
})

describe('the packages', () => {
  it('are pinned as J-1 chose them, and @lezer/lr as its peer wants', () => {
    const d = pkg.dependencies as Record<string, string>
    // lezer-promql is the Prometheus version k8s-service parses queries with (services/k8s-service-go/go.mod)
    const goMod = readFileSync(new URL('../../../../../services/k8s-service-go/go.mod', import.meta.url), 'utf8')
    expect(d['@prometheus-io/lezer-promql']).toBe(/github\.com\/prometheus\/prometheus v(\d+\.\d+\.\d+)/.exec(goMod)?.[1])
    expect(d['@grafana/lezer-logql']).toBe('0.4.2')
    expect(d['@grafana/lezer-traceql']).toBe('1.0.3')
    expect(d['@lezer/lr']).toBe('1.4.10')
  })
})
