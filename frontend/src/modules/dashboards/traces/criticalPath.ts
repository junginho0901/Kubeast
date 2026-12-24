// The critical path of a trace, approximately, as the stretches of time it runs through: from the end of a span back, the
// child that ended last (cut to the span's own time), the span's own stretch after it, then, from where that child
// began, the next child that ended before that, and so on down; a child that overlaps another is left off, and a
// child that runs past its parent is cut at the parent's end. It is worked out on the spans already read (at most 2000), with no read of its own,
// and it is only an estimate: clocks of different services differ, and spans outside the reader's scope or past the
// store's 2000 are not here, so the screen says "approximate" wherever it marks the path.

import type { TraceSpan } from './traceModel'

const startOf = (s: TraceSpan) => {
  const t = Date.parse(s.start)
  return Number.isNaN(t) ? 0 : t
}
const endOf = (s: TraceSpan) => startOf(s) + Math.max(0, s.durationMs || 0)


/** What the floating chat is told of the critical path: not asked for, asked and worked out, or asked and not worked out. */
export type PathState = { state: 'off' } | { state: 'not_counted' } | { state: 'on'; spans: number; services: string[] }

/**
 * The path as the chat is told it, names and counts only: how many spans are on it and the (at most five) services that
 * hold most of its time, longest first. No stretch of time is told. `stretches` null is the path not asked for; one with
 * no span on it, or whose working out failed, is "not counted", never an empty path.
 */
export function pathState(spans: readonly TraceSpan[], stretches: Map<string, Stretch[]> | null): PathState {
  if (stretches === null) return { state: 'off' }
  if (stretches.size === 0) return { state: 'not_counted' }
  const service = new Map(spans.map((s) => [s.spanId, s.service || '']))
  const time = new Map<string, number>()
  for (const [id, list] of stretches) {
    const name = service.get(id)
    if (!name) continue
    time.set(name, (time.get(name) ?? 0) + list.reduce((n, x) => n + Math.max(0, x.to - x.from), 0))
  }
  const services = [...time].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([n]) => n)
  return { state: 'on', spans: stretches.size, services }
}

export interface Stretch {
  from: number
  to: number
}

/**
 * The stretches (in ms) of each span that lie on the approximate critical path, per span ID: the span's own time between
 * its children on the path, and a span with no time of its own there (its children fill it) with an empty list.
 */
export function criticalStretches(spans: TraceSpan[]): Map<string, Stretch[]> {
  const ids = new Set(spans.map((s) => s.spanId))
  const children = new Map<string, TraceSpan[]>()
  const tops: TraceSpan[] = []
  for (const s of spans) {
    if (s.parentSpanId && s.parentSpanId !== s.spanId && ids.has(s.parentSpanId)) {
      const list = children.get(s.parentSpanId) ?? []
      list.push(s)
      children.set(s.parentSpanId, list)
    } else {
      tops.push(s)
    }
  }
  // each span's start and end as numbers, read once
  const timed = new Map<TraceSpan, [number, number]>()
  const times = (k: TraceSpan) => {
    let t = timed.get(k)
    if (!t) { t = [startOf(k), endOf(k)]; timed.set(k, t) }
    return t
  }
  const out = new Map<string, Stretch[]>()
  // a loop, not a recursion: a deep trace does not grow the stack; `out` also stops a parent cycle
  const work: { span: TraceSpan; from: number; to: number }[] = tops.map((span) => ({ span, from: startOf(span), to: endOf(span) }))
  while (work.length > 0) {
    const { span, from, to } = work.pop() as { span: TraceSpan; from: number; to: number }
    if (out.has(span.spanId)) continue
    const own: Stretch[] = []
    out.set(span.spanId, own)
    const kids = (children.get(span.spanId) ?? []).map((k) => ({ k, s: times(k)[0], e: times(k)[1] }))
    let cursor = to
    // the first turn: the child that ends last, cut at the span's end (a tie goes to the one that starts first)
    let first = -1
    let firstEnd = 0
    let firstStart = 0
    kids.forEach((c, i) => {
      const kEnd = Math.min(c.e, cursor)
      const kStart = Math.max(c.s, from)
      if (kEnd <= kStart) return
      if (first < 0 || kEnd > firstEnd || (kEnd === firstEnd && kStart < firstStart)) { first = i; firstEnd = kEnd; firstStart = kStart }
    })
    if (first >= 0) {
      if (cursor > firstEnd) own.push({ from: firstEnd, to: cursor })
      work.push({ span: kids[first].k, from: firstStart, to: firstEnd })
      cursor = firstStart
      // the later turns: the cursor only moves back, so a child past it or with no time inside the span is never taken again; one pass over the rest, the last to end first
      const rest = kids.filter((_, i) => i !== first).sort((a, b) => b.e - a.e || Math.max(a.s, from) - Math.max(b.s, from))
      for (const c of rest) {
        const kStart = Math.max(c.s, from)
        if (c.e > cursor || c.e <= kStart) continue
        if (cursor > c.e) own.push({ from: c.e, to: cursor })
        work.push({ span: c.k, from: kStart, to: c.e })
        cursor = kStart
      }
    }
    if (cursor > from) own.push({ from, to: cursor })
  }
  return out
}

/** The IDs of the spans on the approximate critical path of every top span of the spans given. */
export function criticalPath(spans: TraceSpan[]): Set<string> {
  return new Set(criticalStretches(spans).keys())
}
