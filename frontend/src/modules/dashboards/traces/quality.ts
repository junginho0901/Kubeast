// What is wrong with a trace as it was read, so a person knows how far to trust a comparison or a dependency list drawn
// from it: spans without a service, a parent that was not read, more than one top span, a span that starts before its
// parent or ends after it (clocks that disagree), a repeated span ID, a span with no time, and a store that cut the trace.

import type { TraceAnswer } from './traceModel'

export type QualityKey = 'noService' | 'orphans' | 'tops' | 'beforeParent' | 'afterParent' | 'duplicateIds' | 'noTime' | 'cut'

export interface TraceQuality {
  traceId: string
  spans: number
  // every key with how many spans (or, for tops and cut, how many) it names; zeros are kept so a table has a stable shape
  counts: Record<QualityKey, number>
  // keys that are not zero
  issues: QualityKey[]
}

export const QUALITY_KEYS: QualityKey[] = ['noService', 'orphans', 'tops', 'beforeParent', 'afterParent', 'duplicateIds', 'noTime', 'cut']

// a child may start this much (ms) before its parent or end this much after it before it counts: clocks of two hosts are never equal
export const SKEW_MS = 1

export function traceQuality(trace: Pick<TraceAnswer, 'traceId' | 'spans' | 'truncated' | 'hidden' | 'duplicateIds'>): TraceQuality {
  const spans = trace.spans ?? []
  const counts: Record<QualityKey, number> = { noService: 0, orphans: 0, tops: 0, beforeParent: 0, afterParent: 0, duplicateIds: 0, noTime: 0, cut: 0 }
  const byId = new Map<string, (typeof spans)[number]>()
  for (const s of spans) {
    if (byId.has(s.spanId)) counts.duplicateIds++
    else byId.set(s.spanId, s)
  }
  for (const s of spans) {
    if (!s.service) counts.noService++
    const start = Date.parse(s.start)
    if (Number.isNaN(start)) counts.noTime++
    const hasParent = !!s.parentSpanId && s.parentSpanId !== s.spanId
    const parent = hasParent ? byId.get(s.parentSpanId as string) : undefined
    if (!hasParent) counts.tops++
    else if (!parent) counts.orphans++
    else {
      const ps = Date.parse(parent.start)
      if (!Number.isNaN(start) && !Number.isNaN(ps)) {
        if (start < ps - SKEW_MS) counts.beforeParent++
        if (start + (s.durationMs || 0) > ps + (parent.durationMs || 0) + SKEW_MS) counts.afterParent++
      }
    }
  }
  counts.duplicateIds += trace.duplicateIds ?? 0
  // exactly one top span is the usual shape; the table flags anything else
  const tops = counts.tops
  counts.tops = tops === 1 || spans.length === 0 ? 0 : tops
  counts.cut = (trace.truncated ? 1 : 0) + ((trace.hidden ?? 0) > 0 ? 1 : 0)
  return { traceId: trace.traceId, spans: spans.length, counts, issues: QUALITY_KEYS.filter((k) => counts[k] > 0) }
}
