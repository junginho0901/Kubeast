// The answers of a panel asked of several clusters, put together after the query cache, so a panel of one cluster shares
// its cached read as before: each series labelled and named by its cluster, a cluster that gave nothing said.

import { seriesName } from './format'
import { MULTI_SERIES_MAX } from './multiCluster'
import { retryAfterSeconds, statusOf, storeNotConfigured } from './panelState'
import type { Frame, RequestResult } from './queries'
import { errorText } from './variableState'

export type ClusterNoteKind = 'refused' | 'unreachable' | 'busy' | 'limited' | 'noStore' | 'noPrometheus' | 'cancelled' | 'failed'

/** What one cluster of a panel did not give. */
export interface ClusterNote {
  cluster: string
  name: string
  kind: ClusterNoteKind
  text?: string
  // the whole seconds a limit's Retry-After asked, where it named them
  seconds?: number
  // when the values still drawn for the cluster were read (ms since 1970): they are not those of now
  oldSince?: number
}

export function clusterNote(cluster: { id: string; name: string }, error: unknown): ClusterNote {
  const at = { cluster: cluster.id, name: cluster.name }
  const status = statusOf(error)
  if (status === 403) return { ...at, kind: 'refused' }
  // a 503 that names a wait is a full server, not a cluster out of reach
  if (status === 503) return { ...at, kind: retryAfterSeconds(error) === null ? 'unreachable' : 'busy' }
  if (status === 429) {
    const seconds = retryAfterSeconds(error)
    return { ...at, kind: 'limited', ...(seconds === null ? {} : { seconds }) }
  }
  if (status === 404) {
    const text = errorText(error)
    if (storeNotConfigured(error) || /store/i.test(text)) return { ...at, kind: 'noStore' }
    return { ...at, kind: 'failed', text }
  }
  return { ...at, kind: 'failed', text: errorText(error) }
}

/** The query a frame came from, for naming it apart from the other clusters' same series. */
export interface FrameOrigin {
  cluster: { id: string; name: string }
  legend?: string
  expr?: string
}

const LEGEND_HAS_CLUSTER = /\{\{\s*cluster\s*\}\}/

/**
 * A cluster's frame with the label cluster = the cluster asked (a store's own other value moves to exported_cluster),
 * and a name that tells the clusters apart: the legend's where it writes {{cluster}}, else the series' name and the
 * cluster's.
 */
export function clusterFrame(frame: Frame, origin: FrameOrigin): Frame {
  const { cluster: held, ...rest } = frame.labels
  const labels = { ...rest, cluster: origin.cluster.id, ...(held !== undefined && held !== origin.cluster.id ? { exported_cluster: held } : {}) }
  const of = { id: origin.cluster.id, name: origin.cluster.name }
  if (origin.legend && LEGEND_HAS_CLUSTER.test(origin.legend)) return { ...frame, labels, of: { ...of, byLegend: true }, name: seriesName(labels, origin.legend) }
  const own = seriesName(rest, origin.legend)
  const base = own === '{}' && (!origin.legend || origin.legend === '__auto') ? origin.expr ?? own : own
  return { ...frame, labels, of, name: `${base} · ${origin.cluster.name}` }
}

// a panel's own series, its comparison's and each pinned value's are capped apart, so none pushes another out
export const markOf = (refId: string): string => (refId.includes('~') ? refId.slice(refId.indexOf('~')) : '')

export function capSeries(frames: Frame[]): { frames: Frame[]; more: number } {
  const keyOf = (f: Frame): string => `${markOf(f.refId)}\n${f.of?.id ?? ''}`
  const marks = new Map<string, Map<string, number>>()
  for (const f of frames) {
    const counts = marks.get(markOf(f.refId)) ?? new Map<string, number>()
    marks.set(markOf(f.refId), counts.set(keyOf(f), (counts.get(keyOf(f)) ?? 0) + 1))
  }
  // each cluster has an equal share of the cap, and what a small one leaves goes to the others: none is pushed out whole
  const allowed = new Map<string, number>()
  for (const counts of marks.values()) {
    let left = MULTI_SERIES_MAX
    ;[...counts].sort((a, b) => a[1] - b[1]).forEach(([key, n], i) => {
      const take = Math.min(n, Math.floor(left / (counts.size - i)))
      allowed.set(key, take)
      left -= take
    })
  }
  const kept = frames.filter((f) => {
    const n = allowed.get(keyOf(f)) ?? 0
    allowed.set(keyOf(f), n - 1)
    return n > 0
  })
  return { frames: kept, more: frames.length - kept.length }
}

/** A cluster's answer as its panel draws it. */
export function clusterResult(data: RequestResult, origin: FrameOrigin): RequestResult {
  return { ...data, frames: data.frames.map((f) => clusterFrame(f, origin)), ...(data.cost ? { cost: { ...data.cost, cluster: origin.cluster.id } } : {}) }
}
