// A trace read once, drawn as a flame graph and linked to the profiles screen: no read of its own, the spans are the
// waterfall's. A span is a frame (its service and name), its weight its own time (flame/model.ts treeOfSpans).

import { treeOfSpans, type FlameNode } from '../panels/flame/model'
import type { TraceSpan } from './traceModel'

/** The frame name of a span: its service and its name, so two services' `GET` are two frames. */
export const frameName = (s: Pick<TraceSpan, 'service' | 'name'>): string => (s.service ? `${s.service}: ${s.name}` : s.name)

/**
 * The time each span stands for in the flame: its own duration, but never more than its parent's. Children that run at the
 * same time (or one that outlives its parent) have durations that add up to more than the parent's, which would draw the
 * parent wider than the span it is; their durations are scaled down together so they fill at most the parent's time.
 */
export function flameDurations(spans: readonly TraceSpan[]): Map<string, number> {
  const raw = new Map(spans.map((s) => [s.spanId, Math.max(0, s.durationMs)]))
  const kids = new Map<string, string[]>()
  for (const s of spans) {
    if (s.parentSpanId && raw.has(s.parentSpanId)) kids.set(s.parentSpanId, [...(kids.get(s.parentSpanId) ?? []), s.spanId])
  }
  const out = new Map(raw)
  const queue = spans.filter((s) => !s.parentSpanId || !raw.has(s.parentSpanId)).map((s) => s.spanId)
  const seen = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift() as string
    if (seen.has(id)) continue
    seen.add(id)
    const own = out.get(id) ?? 0
    const children = kids.get(id) ?? []
    const sum = children.reduce((n, c) => n + (raw.get(c) ?? 0), 0)
    const scale = sum > own && sum > 0 ? own / sum : 1
    for (const c of children) {
      out.set(c, (raw.get(c) ?? 0) * scale)
      queue.push(c)
    }
  }
  return out
}

/** The flame tree of a trace's spans (only the spans the answer holds; a span whose parent is not among them is a root). */
export function spanFlameTree(spans: readonly TraceSpan[]): FlameNode {
  const time = flameDurations(spans)
  // an ID is worked out once, for its first span; a later span that repeats it stands for its own time
  const first = new Set<string>()
  const timeOf = (s: TraceSpan) => (first.has(s.spanId) ? Math.max(0, s.durationMs) : (first.add(s.spanId), time.get(s.spanId) ?? 0))
  return treeOfSpans(spans.map((s) => ({ id: s.spanId, parent: s.parentSpanId, name: frameName(s), duration: timeOf(s) })), 'trace')
}

const startMs = (s: TraceSpan): number | null => {
  const t = Date.parse(s.start)
  return Number.isNaN(t) ? null : t
}

/** Half a minute either side of a span: a profile is taken over seconds, so a span of milliseconds asks for 60 s or more. */
export const PROFILE_MARGIN_MS = 30_000

/**
 * Where a span's profiles are: the profiles screen of the cluster the trace was read on, with the span's service (and pod)
 * and its time widened by 30 s each side (epoch ms), as the screen reads them. Null for a span with no service or no
 * readable start, which has nothing to ask a profile store.
 */
export function profileHref(span: TraceSpan, cluster?: string): string | null {
  const start = startMs(span)
  if (!span.service || start === null) return null
  const from = start - PROFILE_MARGIN_MS
  const to = start + Math.max(0, span.durationMs) + PROFILE_MARGIN_MS
  const q = new URLSearchParams({ service: span.service, from: String(from), to: String(to) })
  if (span.pod) q.set('pod', span.pod)
  if (cluster) q.set('cluster', cluster)
  return `/profiles?${q.toString()}`
}
