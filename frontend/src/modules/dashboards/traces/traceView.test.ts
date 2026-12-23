import { describe, expect, it } from 'vitest'

import { criticalPath, criticalStretches } from './criticalPath'
import { genAIOf, hasGenAI, isGenAI } from './genai'
import { jaegerJson, otlpJson } from './traceExport'
import { selfTimes, statsOf } from './stats'
import type { TraceSpan } from './traceModel'
import { descendantCounts, expandOneLevel, timeTicks, visibleRows, waterfallOf } from './waterfall'

const T0 = Date.parse('2026-01-01T00:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const sp = (id: string, parent: string | undefined, startMs: number, durationMs: number, extra: Partial<TraceSpan> = {}): TraceSpan =>
  ({ spanId: id, parentSpanId: parent, name: `op-${id}`, service: id === 'a' ? 'web' : 'db', start: at(startMs), durationMs, ...extra })

// a(0-100) > b(10-40), c(20-90) ; c > d(30-80)
const spans = [sp('a', undefined, 0, 100), sp('b', 'a', 10, 30), sp('c', 'a', 20, 70), sp('d', 'c', 30, 50, { status: 'ERROR' })]

describe('visibleRows and descendantCounts', () => {
  const fall = waterfallOf({ spans })
  it('hides the descendants of a collapsed span only', () => {
    expect(fall.rows.map((r) => r.span.spanId)).toEqual(['a', 'b', 'c', 'd'])
    expect(visibleRows(fall.rows, new Set()).length).toBe(4)
    expect(visibleRows(fall.rows, new Set(['c'])).map((r) => r.span.spanId)).toEqual(['a', 'b', 'c'])
    expect(visibleRows(fall.rows, new Set(['a'])).map((r) => r.span.spanId)).toEqual(['a'])
    expect(visibleRows(fall.rows, new Set(['b'])).length).toBe(4)
  })
  it('counts the spans below each', () => {
    const c = descendantCounts(fall.rows)
    expect(c.get('a')).toBe(3)
    expect(c.get('c')).toBe(1)
    expect(c.get('b')).toBeUndefined()
  })
})

describe('timeTicks', () => {
  it('runs from 0 to the duration in even steps', () => {
    expect(timeTicks(100)).toEqual([{ left: 0, ms: 0 }, { left: 25, ms: 25 }, { left: 50, ms: 50 }, { left: 75, ms: 75 }, { left: 100, ms: 100 }])
    expect(timeTicks(NaN)[4].ms).toBe(0)
  })
})

describe('criticalPath', () => {
  it('follows the child that ended last, down to a leaf', () => {
    expect([...criticalPath(spans)].sort()).toEqual(['a', 'c', 'd'])
  })
  it('ends on a parent cycle (no top span, so no path)', () => {
    const loop = [sp('x', 'y', 0, 10), sp('y', 'x', 0, 10)]
    expect(criticalPath(loop).size).toBe(0)
    expect(criticalPath([])).toEqual(new Set())
  })
})

describe('stats', () => {
  it('works out the own time from the union of the children', () => {
    const own = selfTimes(spans)
    expect(own.get('a')).toBe(20) // b and c cover 10..90
    expect(own.get('c')).toBe(20)
    expect(own.get('d')).toBe(50)
  })
  it('groups by service and by name, the most time first', () => {
    const s = statsOf(spans, 'service')
    expect(s.map((r) => r.key)).toEqual(['db', 'web'])
    expect(s[0]).toMatchObject({ count: 3, totalMs: 150, maxMs: 70, errors: 1 })
    expect(statsOf(spans, 'name').length).toBe(4)
  })
})

describe('genai', () => {
  const g = sp('g', 'a', 0, 5, { attributes: { 'gen_ai.request.model': 'm1', 'gen_ai.usage.input_tokens': '12', 'gen_ai.usage.output_tokens': '3', 'gen_ai.prompt.0.content': 'hi', 'gen_ai.completion.0.content': 'yo' } })
  it('is a GenAI span only with a gen_ai attribute', () => {
    expect(isGenAI(sp('a', undefined, 0, 1))).toBe(false)
    expect(genAIOf(sp('a', undefined, 0, 1))).toBeNull()
    expect(hasGenAI(spans)).toBe(false)
    expect(hasGenAI([...spans, g])).toBe(true)
  })
  it('reads the model, the tokens and the text', () => {
    expect(genAIOf(g)).toMatchObject({ model: 'm1', inputTokens: 12, outputTokens: 3, input: 'hi', output: 'yo' })
  })
})

describe('trace files', () => {
  const t = { traceId: 'ab12', spans: [sp('a', undefined, 0, 100, { attributes: { k: 'v' }, kind: 'SERVER' }), sp('d', 'a', 30, 50, { status: 'ERROR' })] }
  it('writes Jaeger JSON with a process for each service', () => {
    const j = JSON.parse(jaegerJson(t))
    expect(j.data[0].spans).toHaveLength(2)
    expect(Object.keys(j.data[0].processes).length).toBe(2)
    expect(j.data[0].spans[1].references[0].spanID).toBe('a')
    expect(j.data[0].spans[1].duration).toBe(50000)
  })
  it('writes OTLP JSON with nanosecond times', () => {
    const o = JSON.parse(otlpJson(t))
    const s = o.resourceSpans.flatMap((r: any) => r.scopeSpans[0].spans)
    expect(s).toHaveLength(2)
    expect(s.find((x: any) => x.spanId === 'a').startTimeUnixNano).toBe(String(T0 * 1000000))
    expect(s.find((x: any) => x.spanId === 'd').status.code).toBe(2)
  })
})

describe('criticalStretches', () => {
  it('follows sequential children back from the end, with the span\'s own time between them', () => {
    // a(0-100) > x(10-30), y(40-60)
    const list = [sp('a', undefined, 0, 100), sp('x', 'a', 10, 20), sp('y', 'a', 40, 20)]
    const m = criticalStretches(list)
    const rel = (id: string) => m.get(id)?.map((s) => ({ from: s.from - T0, to: s.to - T0 }))
    expect([...m.keys()].sort()).toEqual(['a', 'x', 'y'])
    expect(rel('a')).toEqual([{ from: 60, to: 100 }, { from: 30, to: 40 }, { from: 0, to: 10 }])
    expect(rel('x')).toEqual([{ from: 10, to: 30 }])
  })

  it('cuts a child that runs past its parent, and leaves off a child that overlaps the one on the path', () => {
    // a(0-100) > z(90-150) cut to 90-100, o(20-95) overlaps z and starts before it, so only z stays; z leaves 90 on
    const list = [sp('a', undefined, 0, 100), sp('z', 'a', 90, 60), sp('o', 'a', 20, 75)]
    const m = criticalStretches(list)
    const rel = (id: string) => m.get(id)?.map((s) => ({ from: s.from - T0, to: s.to - T0 }))
    expect(rel('z')).toEqual([{ from: 90, to: 100 }])
    expect(m.has('o')).toBe(false)
    expect(rel('a')).toEqual([{ from: 0, to: 90 }])
  })

  it('gives a span its children fill an empty list', () => {
    const list = [sp('a', undefined, 0, 50), sp('x', 'a', 0, 50)]
    expect(criticalStretches(list).get('a')).toEqual([])
  })
})

describe('expandOneLevel', () => {
  // a > b > c > d, folded at a, b and c
  const chain = [sp('a', undefined, 0, 100), sp('b', 'a', 0, 90), sp('c', 'b', 0, 80), sp('d', 'c', 0, 70)]
  const fall = waterfallOf({ spans: chain })

  it('opens the shallowest folded span that is shown, then the next', () => {
    const all = new Set(['a', 'b', 'c'])
    const one = expandOneLevel(fall.rows, all)
    expect([...one].sort()).toEqual(['b', 'c'])
    const two = expandOneLevel(fall.rows, one)
    expect([...two]).toEqual(['c'])
    expect(expandOneLevel(fall.rows, two).size).toBe(0)
    expect(expandOneLevel(fall.rows, new Set())).toEqual(new Set())
  })

  it('opens only the shallowest of the folded spans that are shown at once', () => {
    // a > b > b1 and a > e > f > f1: b (depth 1) and f (depth 2) are both shown and folded
    const tree = [sp('a', undefined, 0, 100), sp('b', 'a', 0, 40), sp('b1', 'b', 0, 30), sp('e', 'a', 50, 40), sp('f', 'e', 50, 30), sp('f1', 'f', 50, 20)]
    const rows = waterfallOf({ spans: tree }).rows
    const next = expandOneLevel(rows, new Set(['b', 'f']))
    expect([...next]).toEqual(['f'])
  })
})
