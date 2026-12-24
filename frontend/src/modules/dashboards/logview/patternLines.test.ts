import { beforeEach, describe, expect, it, vi } from 'vitest'

const logql = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({ queryApi: { logql } }))

import { filterOf, PATTERN_LINES, PATTERN_QUERY_MAX, patternIsCut, patternQuery, patternRegex, patternsApi } from './patterns'

describe('a pattern as a regular expression', () => {
  it('escapes the text and turns each Loki placeholder into any run', () => {
    expect(patternRegex('GET /a.b?x=<_> took <_>ms')).toBe('GET /a\\.b\\?x=.* took .*ms')
    expect(patternRegex('a(b)[c]|d<_>')).toBe('a\\(b\\)\\[c\\]\\|d.*')
    const re = new RegExp(patternRegex('user <_> logged in from <_>'))
    expect(re.test('user 42 logged in from 10.0.0.1')).toBe(true)
    expect(re.test('user 42 logged out')).toBe(false)
  })
  it("turns every VictoriaLogs collapse_nums placeholder into any run, as recorded patterns read", () => {
    expect(new RegExp(patternRegex('GET /health <N> <N>ms', true)).test('GET /health 200 3ms')).toBe(true)
    const dial = new RegExp(patternRegex('ERROR dial tcp <IP4>:<N>: connection refused', true))
    expect(dial.test('ERROR dial tcp 10.1.2.3:5432: connection refused')).toBe(true)
    expect(patternRegex('<UUID> <TIME> <DATE> <DATETIME> <IP4>')).toBe('.* .* .* .* .*')
  })
  it('holds a VictoriaLogs pattern to the whole line, and leaves Loki and cut patterns open', () => {
    expect(new RegExp(patternRegex('proxy ready', true)).test('proxy ready in 5ms')).toBe(false)
    expect(new RegExp(patternRegex('proxy ready', true)).test('proxy ready')).toBe(true)
    expect(patternRegex('proxy ready')).toBe('proxy ready')
    // a short pattern that ends with … is the line's own text, not a cut one
    expect(patternRegex('proxy ready…', true)).toBe('^proxy ready…$')
  })
  it('drops the cut mark and a half placeholder at the end of a cut pattern', () => {
    const long = `${'x'.repeat(500)}…`
    expect(patternIsCut(long)).toBe(true)
    expect(patternRegex(long)).toBe('x'.repeat(500))
    expect(patternRegex(`${'y'.repeat(490)} <N> b <UU…`)).toBe(`${'y'.repeat(490)} .* b `)
    expect(patternRegex(`${'y'.repeat(497)} <_…`)).toBe(`${'y'.repeat(497)} `)
    expect(patternRegex(long)).not.toContain('…')
    expect(patternIsCut(`${'x'.repeat(499)}…`)).toBe(false)
    expect(patternIsCut(`${'x'.repeat(501)}…`)).toBe(false)
  })
})

describe("a VictoriaLogs panel's filter", () => {
  it('is the query up to its first pipe outside quotes, none for an empty one or a comment', () => {
    expect(filterOf('k8s.pod.name:web error | stats count()')).toBe('k8s.pod.name:web error')
    expect(filterOf('{app="a|b"} "x|y"  | limit 5')).toBe('{app="a|b"} "x|y"')
    expect(filterOf('*')).toBe('*')
    expect(filterOf('  | limit 5')).toBeUndefined()
    expect(filterOf('error # why')).toBeUndefined()
    expect(filterOf(undefined)).toBeUndefined()
  })
  it('is grouped in the line-filter query unless it is a stream selector', () => {
    expect(patternQuery('a or b', 'x <N>', 'victorialogs')).toEqual({ q: '(a or b) _msg:~"^x .*$"' })
    expect(patternQuery('{app="web"} error or warn', 'x', 'victorialogs')).toEqual({ q: '({app="web"} error or warn) _msg:~"^x$"' })
  })
  it('sends the line filter alone for `*`', () => {
    expect(patternQuery('*', 'x <N>', 'victorialogs')).toEqual({ q: '_msg:~"^x .*$"' })
  })
})

describe('the query behind a pressed pattern', () => {
  beforeEach(() => {
    logql.mockReset()
  })
  it("keeps the panel's selector and filters the lines by the regular expression", () => {
    expect(patternQuery('{namespace="apps",app="web"}', 'GET /health <_> <_>ms')).toEqual({ q: '{namespace="apps",app="web"} |~ "GET /health .* .*ms"' })
    expect(patternQuery('{app="web"}', 'GET /a.b <N>', 'victorialogs')).toEqual({ q: '({app="web"}) _msg:~"^GET /a\\\\.b .*$"' })
  })
  it('says too long past the route limit, and fits a cut pattern under it', () => {
    expect(patternQuery('{a="b"}', 'x'.repeat(PATTERN_QUERY_MAX))).toEqual({ tooLong: true })
    expect('q' in patternQuery('{a="b"}', `${'x'.repeat(500)}…`)).toBe(true)
    // a pattern of 500 characters stays under it
    expect('q' in patternQuery('{a="b"}', 'x'.repeat(500))).toBe(true)
  })
  it("reads through the panel's own log read once, 100 lines, in the namespace", async () => {
    logql.mockResolvedValue({ lines: [], truncated: false, bytes: 0 })
    const range = { start: '2026-12-13T00:00:00Z', end: '2026-12-13T01:00:00Z' }
    await patternsApi.lines('kind-a', 'apps', range, '{a="b"} |~ "x"')
    expect(logql).toHaveBeenCalledTimes(1)
    expect(logql.mock.calls[0]).toEqual(['kind-a', '{a="b"} |~ "x"', range.start, range.end, PATTERN_LINES, undefined, undefined, 'apps'])
  })
})
