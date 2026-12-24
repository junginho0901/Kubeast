import { describe, expect, it } from 'vitest'

import { layoutOf } from '../../panels/nodeGraph'
import { deepDeps } from '../deepDeps'
import { depCalls } from '../depGraph'
import { diffTraces } from '../diff/traceDiff'
import { MAX_FILE_BYTES, MAX_SPANS_PER_TRACE, MAX_TRACES_PER_FILE, errorLine, parseTraceFile } from './parseTraceFile'

const jaeger = {
  data: [{
    traceID: 'ABCD',
    processes: { p1: { serviceName: 'checkout' }, p2: { serviceName: 'db' } },
    spans: [
      { traceID: 'ABCD', spanID: 'a1', operationName: 'GET /x', startTime: 1_700_000_000_000_000, duration: 5000, processID: 'p1', references: [] },
      { traceID: 'ABCD', spanID: 'b2', operationName: 'select', startTime: 1_700_000_000_001_000, duration: 2000, processID: 'p2', references: [{ refType: 'CHILD_OF', traceID: 'ABCD', spanID: 'a1' }], tags: [{ key: 'error', type: 'bool', value: true }] },
    ],
  }],
}

const otlpDoc = (traceId: string) => ({
  resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'cart' } }] },
    scopeSpans: [{ spans: [{ traceId, spanId: 's1', name: 'op', kind: 2, startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000010000000', status: { code: 2, message: 'boom' }, attributes: [{ key: 'http.status_code', value: { intValue: '500' } }] }] }],
  }],
})

describe('parseTraceFile', () => {
  it('reads a Jaeger export into a trace with services, parents and errors', () => {
    const r = parseTraceFile('j.json', JSON.stringify(jaeger))
    expect(r.errors).toEqual([])
    const t = r.traces[0]
    expect(t.traceId).toBe('abcd')
    expect(t.spans.map((s) => [s.spanId, s.service, s.parentSpanId, s.durationMs])).toEqual([['a1', 'checkout', undefined, 5], ['b2', 'db', 'a1', 2]])
    expect(t.errors).toBe(1)
    expect(t.spans[0].start).toBe('2023-11-14T22:13:20.000Z')
  })

  it('reads an OTLP document', () => {
    const r = parseTraceFile('o.json', JSON.stringify(otlpDoc('AA11')))
    expect(r.errors).toEqual([])
    const s = r.traces[0].spans[0]
    expect(r.traces[0].traceId).toBe('aa11')
    expect([s.service, s.kind, s.status, s.statusMessage, s.durationMs, s.attributes?.['http.status_code']]).toEqual(['cart', 'server', 'ERROR', 'boom', 10, '500'])
  })

  it('gives a failed span the status the call graph and the comparison count', () => {
    const span = (spanId: string, parentSpanId: string, service: string, code: number) => ({
      resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
      scopeSpans: [{ spans: [{ traceId: 'aa', spanId, parentSpanId, name: spanId, startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000010000000', status: { code } }] }],
    })
    const { traces } = parseTraceFile('o.json', JSON.stringify({ resourceSpans: [span('1', '', 'web', 0), span('2', '1', 'api', 2)] }))
    const deps = deepDeps(traces)
    expect(deps.failed).toEqual(['api'])
    expect(deps.edges.map((e) => e.errors)).toEqual([1])
    const health = layoutOf(depCalls(deps.edges, deps.failed), { errorsOnly: false }).nodes.map((n) => [n.label, n.health])
    expect(health).toEqual(expect.arrayContaining([['api', 'error'], ['web', 'ok']]))
    expect(diffTraces(traces[0], traces[0]).b.errors).toBe(1)
  })

  it('reads one OTLP document a line and names the bad line', () => {
    const text = [JSON.stringify(otlpDoc('01')), '{"resourceSpans": [', JSON.stringify(otlpDoc('02'))].join('\n')
    const r = parseTraceFile('l.jsonl', text)
    expect(r.traces.map((t) => t.traceId)).toEqual(['01', '02'])
    expect(r.errors.map((e) => [e.line, e.code])).toEqual([[2, 'syntax']])
  })

  it('names the line of a syntax error in a pretty-printed file', () => {
    const text = '{\n  "data": [\n    {,\n  ]\n}'
    const r = parseTraceFile('b.json', text)
    expect(r.traces).toEqual([])
    expect(r.errors[0].code).toBe('syntax')
    expect(r.errors[0].line).toBeGreaterThanOrEqual(1)
  })

  it('names one broken JSON for a pretty-printed file that does not parse, not an error a line', () => {
    const text = '{\n  "data": [\n    {,\n  ]\n}'
    const r = parseTraceFile('b.json', text)
    expect(r.traces).toEqual([])
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].code).toBe('syntax')
    // still one error when every line of it would read as a document of its own
    const lines = parseTraceFile('c.json', '{\n"a": 1,\n"b": 2\n"c": 3\n}')
    expect(lines.errors).toHaveLength(1)
    expect(lines.errors[0].code).toBe('syntax')
  })

  it('still names each bad line of a one-document-a-line file whose first line reads', () => {
    const text = [JSON.stringify(otlpDoc('01')), '{"resourceSpans": [', '{"resourceSpans": [{', JSON.stringify(otlpDoc('02'))].join('\n')
    const r = parseTraceFile('l.jsonl', text)
    expect(r.traces.map((t) => t.traceId)).toEqual(['01', '02'])
    expect(r.errors.map((e) => [e.line, e.code])).toEqual([[2, 'syntax'], [3, 'syntax']])
  })

  it('reads the other lines of a one-document-a-line file whose first line is the broken one, and names that line', () => {
    const first = parseTraceFile('f.jsonl', ['{"resourceSpans": [', JSON.stringify(otlpDoc('01')), JSON.stringify(otlpDoc('02'))].join('\n'))
    expect(first.traces.map((t) => t.traceId)).toEqual(['01', '02'])
    expect(first.errors.map((e) => [e.line, e.code])).toEqual([[1, 'syntax']])
    // blank lines first, and CRLF, do not move the numbers
    const blanks = parseTraceFile('g.jsonl', ['', '', '{"resourceSpans": [', JSON.stringify(otlpDoc('01')), JSON.stringify(otlpDoc('02'))].join('\r\n'))
    expect(blanks.traces).toHaveLength(2)
    expect(blanks.errors.map((e) => e.line)).toEqual([3])
    // a pretty-printed broken file that starts with blank lines is still one error
    const pretty = parseTraceFile('h.json', '\n\n{\n  "data": [\n    {,\n  ]\n}')
    expect(pretty.errors).toHaveLength(1)
  })

  it('refuses a file of another shape, an empty one and a large one', () => {
    expect(parseTraceFile('x.json', '{"hello":1}').errors[0]).toMatchObject({ code: 'format', line: 1 })
    expect(parseTraceFile('x.json', '[1,2]').errors[0].code).toBe('format')
    expect(parseTraceFile('x.json', '  \n').errors[0].code).toBe('empty')
    expect(parseTraceFile('x.json', '{}', MAX_FILE_BYTES + 1).errors[0].code).toBe('too_large')
  })

  it('says how many traces a file holds past the 50 it shows', () => {
    const many = { data: Array.from({ length: 60 }, (_, i) => ({ traceID: `t${i}`, processes: {}, spans: [{ spanID: 's', operationName: 'op', startTime: 1_700_000_000_000_000, duration: 1000, processID: 'p' }] })) }
    const r = parseTraceFile('many.json', JSON.stringify(many))
    expect([r.traces.length, r.cutTraces, r.errors]).toEqual([MAX_TRACES_PER_FILE, 10, []])
    expect(parseTraceFile('j.json', JSON.stringify(jaeger)).cutTraces).toBe(0)
  })

  it('keeps the failed spans first, then by start, past 2000 spans, and says the trace came from a file', () => {
    const spans = Array.from({ length: 2500 }, (_, i) => ({
      traceId: 'aa', spanId: `s${i}`, name: 'op', startTimeUnixNano: String(1_700_000_000_000_000_000n + BigInt(2499 - i) * 1_000_000n), endTimeUnixNano: String(1_700_000_001_000_000_000n),
      status: i >= 2400 ? { code: 2 } : undefined,
    }))
    const r = parseTraceFile('big.json', JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }))
    const t = r.traces[0]
    expect([t.spans.length, t.total, t.truncated, t.source, t.errors]).toEqual([MAX_SPANS_PER_TRACE, 2500, true, 'file', 100])
    expect(t.spans.slice(0, 100).every((s) => s.status === 'ERROR')).toBe(true)
    const starts = t.spans.slice(100).map((s) => s.start)
    expect(starts).toEqual([...starts].sort())
    expect(t.spans.slice(100).some((s) => s.spanId === 's0')).toBe(false)
  })

  it('counts the line from a position', () => {
    expect(errorLine('a\nb\nc', 'Unexpected token at position 4')).toBe(3)
    expect(errorLine('x', 'Expected , in JSON (line 7 column 2)')).toBe(7)
    expect(errorLine('x', 'nothing')).toBe(1)
  })
})

describe('spans of a file that repeat an ID', () => {
  it('keep the first of each ID and count the others', () => {
    const dup = { data: [{ traceID: 'ABCD', processes: { p1: { serviceName: 'x' } }, spans: ['n2', 'n3', 'n0'].map((name, i) => ({ traceID: 'ABCD', spanID: 's0', operationName: name, startTime: 1_700_000_000_000_000 + i * 1000, duration: 5000, processID: 'p1', references: [] })) }] }
    const got = parseTraceFile('d.json', JSON.stringify(dup))
    expect(got.traces).toHaveLength(1)
    expect(got.traces[0].spans.map((s) => s.name)).toEqual(['n2'])
    expect(got.traces[0].duplicateIds).toBe(2)
    expect(got.traces[0].total).toBe(1)
  })
})
