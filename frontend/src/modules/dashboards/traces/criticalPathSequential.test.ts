import { describe, expect, it } from 'vitest'

import { criticalStretches, type Stretch } from './criticalPath'
import type { TraceSpan } from './traceModel'

const T0 = Date.parse('2026-01-01T00:00:00Z')
const span = (id: string, parent: string | undefined, at: number, ms: number): TraceSpan => ({ spanId: id, parentSpanId: parent, name: id, service: 's', start: new Date(T0 + at).toISOString(), durationMs: ms })

// the path as it was first written: after each pick, every child left is looked at again
function reference(spans: TraceSpan[]): Map<string, Stretch[]> {
  const startOf = (s: TraceSpan) => Date.parse(s.start)
  const endOf = (s: TraceSpan) => startOf(s) + Math.max(0, s.durationMs || 0)
  const kids = new Map<string, TraceSpan[]>()
  const tops: TraceSpan[] = []
  for (const s of spans) {
    if (s.parentSpanId && s.parentSpanId !== s.spanId && spans.some((x) => x.spanId === s.parentSpanId)) kids.set(s.parentSpanId, [...(kids.get(s.parentSpanId) ?? []), s])
    else tops.push(s)
  }
  const out = new Map<string, Stretch[]>()
  const work = tops.map((span) => ({ span, from: startOf(span), to: endOf(span) }))
  while (work.length > 0) {
    const { span, from, to } = work.pop()!
    if (out.has(span.spanId)) continue
    const own: Stretch[] = []
    out.set(span.spanId, own)
    const rest = [...(kids.get(span.spanId) ?? [])]
    let cursor = to
    for (;;) {
      let best: TraceSpan | undefined
      let bestEnd = 0
      let bestStart = 0
      for (const k of rest) {
        const kEnd = Math.min(endOf(k), cursor)
        const kStart = Math.max(startOf(k), from)
        if ((cursor !== to && endOf(k) > cursor) || kEnd <= kStart) continue
        if (!best || kEnd > bestEnd || (kEnd === bestEnd && kStart < bestStart)) { best = k; bestEnd = kEnd; bestStart = kStart }
      }
      if (!best) break
      if (cursor > bestEnd) own.push({ from: bestEnd, to: cursor })
      work.push({ span: best, from: bestStart, to: bestEnd })
      rest.splice(rest.indexOf(best), 1)
      cursor = bestStart
    }
    if (cursor > from) own.push({ from, to: cursor })
  }
  return out
}

describe('the critical path with many children', () => {
  it('is the same as the first way of working it out, on traces with overlaps, ties, children past the parent and gaps', () => {
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    for (let round = 0; round < 200; round++) {
      const spans = [span('r', undefined, 0, 100)]
      const n = 1 + rnd(25)
      for (let i = 0; i < n; i++) spans.push(span(`c${i}`, i > 3 && rnd(3) === 0 ? `c${rnd(i)}` : 'r', rnd(120) - 10, rnd(60)))
      expect([...criticalStretches(spans)]).toEqual([...reference(spans)])
    }
  })

  it('works out 1 999 children that run one after the other under a root that covers them, well under a second', () => {
    const spans = [span('r', undefined, 0, 30_000), ...Array.from({ length: 1999 }, (_, i) => span(`c${i}`, 'r', i * 10 + 5, 9))]
    const from = performance.now()
    const got = criticalStretches(spans)
    const ms = performance.now() - from
    expect(got.size).toBe(2000)
    expect(ms).toBeLessThan(200)
  })
})
