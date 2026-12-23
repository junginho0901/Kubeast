// What a click on a span's link does (SpanLinks): the link is asked of the query pool on the click, never before, and
// its answer becomes where the screen goes — Explore with the one query (logs ±2 s, metrics ±2 min), the pod's drawer —
// or what it says in place: lines tied by no trace ID (approximate, opened by a second click), the queries of the
// span's metrics (each opened by itself), or why there is no link.

import {
  askSignalLink, exploreHref, exploreKindOf, linkFailure, spanParams,
  type LinkAnswer, type SignalLinkKind, type SpanLike,
} from '@/utils/signalLinks'

export type SpanLinkKind = Extract<SignalLinkKind, 'spanToLogs' | 'spanToMetrics' | 'spanToPod'>

export const SPAN_LINK_KINDS: readonly SpanLinkKind[] = ['spanToLogs', 'spanToMetrics', 'spanToPod']

export type SpanLinkResult =
  | { kind: SpanLinkKind; state: 'go'; href: string }
  | { kind: SpanLinkKind; state: 'pod'; namespace: string; pod: string }
  | { kind: SpanLinkKind; state: 'approximate'; href: string; dropped: string[] }
  | { kind: SpanLinkKind; state: 'menu'; queries: { name: string; store: string; href: string }[]; off: { name: string; reason: string }[] }
  | { kind: SpanLinkKind; state: 'off'; reason: string }
  | { kind: SpanLinkKind; state: 'failed'; reason: string }

const ms = (t: string | undefined) => {
  const n = t ? Date.parse(t) : NaN
  return Number.isNaN(n) ? null : n
}

/** The result of an answer: on is a place to go, off is why. */
export function resultOf(kind: SpanLinkKind, a: LinkAnswer, cluster?: string): SpanLinkResult {
  if (kind === 'spanToLogs') {
    const l = a.logs
    const from = ms(l?.start)
    const to = ms(l?.end)
    if (!l?.on || !l.query || from === null || to === null) return { kind, state: 'off', reason: l?.reason || 'no link' }
    const store = l.store === 'victorialogs' ? 'victorialogs' : 'loki'
    const href = exploreHref({ store, expr: l.query, kind: exploreKindOf(store), from, to, cluster })
    return l.approximate ? { kind, state: 'approximate', href, dropped: l.dropped ?? [] } : { kind, state: 'go', href }
  }
  if (kind === 'spanToMetrics') {
    const m = a.metrics
    const from = ms(m?.start)
    const to = ms(m?.end)
    if (!m?.on || !m.queries?.length || from === null || to === null) return { kind, state: 'off', reason: m?.reason || 'no link' }
    return {
      kind, state: 'menu', off: m.off ?? [],
      queries: m.queries.map((q) => ({ name: q.name, store: q.store, href: exploreHref({ store: q.store, expr: q.query, kind: exploreKindOf(q.store, true), from, to, cluster }) })),
    }
  }
  const p = a.pod
  if (!p?.on || !p.namespace || !p.pod) return { kind, state: 'off', reason: p?.reason || 'no link' }
  return { kind, state: 'pod', namespace: p.namespace, pod: p.pod }
}

/** A click's result: the link asked of the pool for the span on the cluster, then resultOf; a failed ask says why. */
export async function spanLinkResult(kind: SpanLinkKind, span: SpanLike, traceId: string, cluster: string, ask = askSignalLink): Promise<SpanLinkResult> {
  try {
    return resultOf(kind, await ask(cluster, kind, spanParams(span, traceId)), cluster)
  } catch (err) {
    return { kind, state: 'failed', reason: linkFailure(err) }
  }
}
