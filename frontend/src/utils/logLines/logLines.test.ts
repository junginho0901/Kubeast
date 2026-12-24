import { describe, expect, it } from 'vitest'

import cases from './logLevel.cases.json'
import { dedupLines, dedupOf, lineAddress, logLevel, prettyLine, stepLine } from './logLines'

describe('a line\'s level', () => {
  // the same lines tool-server's TestLogLevelCasesMatchTheScreen reads through its own rule (pod_log_shape.go levelOf)
  it.each(cases)('$line is $level', ({ line, level }) => {
    expect(logLevel(line)).toBe(level)
  })
})

describe('folding repeated lines', () => {
  const lines = [{ line: 'GET /a 200 12ms' }, { line: 'GET /a 200 15ms' }, { line: 'boom' }, { line: 'GET /a 200 12ms' }]

  it('keeps every line for none and folds only identical lines for exact, in first-seen order', () => {
    expect(dedupLines(lines, 'none')).toHaveLength(4)
    const exact = dedupLines(lines, 'exact')
    expect(exact.map((r) => [r.line.line, r.count])).toEqual([['GET /a 200 12ms', 2], ['GET /a 200 15ms', 1], ['boom', 1]])
  })

  it('folds lines that differ in their numbers only, or only in punctuation and digits, as asked', () => {
    expect(dedupLines(lines, 'numbers').map((r) => r.count)).toEqual([3, 1])
    expect(dedupLines(lines, 'numbers').map((r) => r.line.line)).toEqual(['GET /a 200 12ms', 'boom'])
    expect(dedupLines([{ line: 'user 12 ok' }, { line: 'user=34;ok' }, { line: 'user.a ok' }], 'signature').map((r) => r.count)).toEqual([2, 1])
  })

  it('reads an unknown strategy as none', () => {
    expect(dedupOf('weird')).toBe('none')
    expect(dedupOf('exact')).toBe('exact')
  })
})

describe('a JSON line', () => {
  it('is written out with its indent, and any other line stays as it is', () => {
    expect(prettyLine('{"a":1,"b":{"c":2}}')).toBe('{\n  "a": 1,\n  "b": {\n    "c": 2\n  }\n}')
    expect(prettyLine('plain text {x}')).toBe('plain text {x}')
    expect(prettyLine('{broken')).toBe('{broken')
    expect(prettyLine('[1,2]')).toBe('[1,2]')
  })
})

describe('the address of a line', () => {
  const base = { origin: 'https://k.example', pathname: '/dashboards/abc', search: 'viewPanel=old&refresh=10s&var-ns=prod' }

  it('opens the panel large on a range round the line and names the line by its time, keeping the variables', () => {
    const url = new URL(lineAddress(base, 'logs-1', '2026-12-09T10:00:00Z') as string)
    expect(url.pathname).toBe('/dashboards/abc')
    expect(url.searchParams.get('viewPanel')).toBe('logs-1')
    expect(url.searchParams.get('logline')).toBe('2026-12-09T10:00:00Z')
    expect(url.searchParams.get('var-ns')).toBe('prod')
    expect(url.searchParams.has('refresh')).toBe(false)
    const ms = Date.parse('2026-12-09T10:00:00Z')
    expect(Number(url.searchParams.get('from'))).toBeLessThan(ms)
    expect(Number(url.searchParams.get('to'))).toBeGreaterThan(ms)
  })

  it('holds no line text: only the time and the panel name travel', () => {
    const text = lineAddress(base, 'logs-1', '2026-12-09T10:00:00Z') as string
    expect(text).not.toMatch(/password|secret|token=/i)
    expect([...new URL(text).searchParams.keys()].sort()).toEqual(['from', 'logline', 'to', 'var-ns', 'viewPanel'])
  })

  it('gives none for a time that is not one', () => {
    expect(lineAddress(base, 'logs-1', 'not a time')).toBeNull()
  })
})

describe('J and K', () => {
  it('start at the first or the last line, step one and stop at the ends', () => {
    expect(stepLine(null, 'j', 5)).toBe(0)
    expect(stepLine(null, 'k', 5)).toBe(4)
    expect(stepLine(2, 'j', 5)).toBe(3)
    expect(stepLine(0, 'k', 5)).toBe(0)
    expect(stepLine(4, 'j', 5)).toBe(4)
    expect(stepLine(null, 'j', 0)).toBeNull()
  })
})
