import { useRef } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'

import { isForbiddenError } from '@/services/api/client'
import { dropsHeldOnRefusal } from '@/services/refusedDown'
import { requestKey, runRequest, warningsOf, type Frame, type PanelRequest, type RequestResult } from './queries'
import type { PanelResult } from './panels/common'
import { capSeries, clusterNote, clusterResult, markOf, type ClusterNote, type FrameOrigin } from './clusterMerge'
import { statusOf } from './panelState'

export interface PanelRead {
  result: PanelResult | null
  // the first read is on its way
  loading: boolean
  // a later read is on its way: the panel keeps drawing the one before (no flash on a refresh)
  refreshing: boolean
  error?: unknown
  // the cluster has no Prometheus to read
  unavailable: boolean
  // of a panel asked of several clusters: those that gave nothing, and why
  clusterNotes?: ClusterNote[]
  // ... and those whose series in result are of an earlier read than the others: not counted as what is read now
  staleClusters?: string[]
  // when the answer in result was read (ms since 1970): the oldest of its reads
  readAt?: number
  // when each of its reads was made, which changes when any one of them is read again (readAt is the oldest alone)
  readKey?: string
  // a later read failed while result stays drawn: when (ms since 1970); error is that failure until a read is whole
  failedAt?: number
  // reads again only the requests that failed (the panel's own Try again); none where the read is not its own
  retry?: () => void
  // when the failure was answered (ms since 1970), which a read limit's Retry-After counts from
  errorAt?: number
  // the person cancelled the reads: with an answer before it, result is that answer and nothing else says so; with none, result is null
  cancelled?: boolean
  // cancels the reads on their way: the store's work stops with them (the request is aborted)
  cancel?: () => void
}

/** A query of a panel's requests as useQueries gives it, in the fields panelReadOf reads. */
export interface ReadSnapshot {
  skipped: boolean
  // pending or fetching
  pending: boolean
  failed: boolean
  // asked and not on its way with no answer and no failure: a read that was cancelled before it had one
  stopped?: boolean
  data?: RequestResult
  // the refId of the request that was asked: the frames of a read shared with another panel are named by it
  refId?: string
  // of a panel asked of several clusters: the cluster this read is of, with what names its series
  from?: FrameOrigin
  error?: unknown
  dataUpdatedAt: number
  errorUpdatedAt: number
}

/** A cluster's series of one mark as last drawn, and what was said of it when a later read of them did not come. */
interface Unit {
  at: number
  stale: boolean
  note?: ClusterNote
}

/**
 * What a panel keeps between its reads: the last whole answer, when it was read, what it was read for (view: what the
 * screen names as the same reading, a refresh apart) and the failure of a later read while it stays drawn.
 */
export interface Kept {
  result: PanelResult
  readAt: number
  readKey?: string
  view?: string
  // of several clusters: when each cluster's series were read and whether a later read of them did not come
  units?: Record<string, Unit>
  failure?: { error: unknown; at: number }
}

/**
 * A panel's read from its queries and what it kept: the merged answer once every read is in; while a later read is on
 * its way, or has failed, the answer before, with when it was read; and once a later read failed, that failure, which
 * stays (through the next read on its way) until a read is whole again, so the panel says its drawing is older than
 * its last refresh. A view other than the kept one's keeps nothing: an answer to another question is not drawn for it.
 */
export function panelReadOf(kept: Kept | null, reads: ReadSnapshot[], view?: string): { read: PanelRead; kept: Kept | null } {
  if (reads.some((q) => q.from)) return severalReadOf(kept, reads, view)
  let k = kept && (view === undefined || kept.view === view) ? kept : null
  const asked = reads.filter((q) => !q.skipped)
  // a refusal is the one failure that reads for the panel whichever query it came from, so the panel says the same
  // whatever order its queries are in: it takes down what was held, a later 502 beside it does not put it back
  const failed = asked.find((q) => q.failed && isForbiddenError(q.error)) ?? asked.find((q) => q.failed)
  const pending = asked.some((q) => q.pending && !q.stopped)
  if (!pending && !failed && asked.some((q) => q.stopped)) {
    // the reads that did come in are not drawn alone: the panel shows what it kept, or says it was cancelled
    return {
      read: { result: k?.result ?? null, loading: false, refreshing: false, unavailable: false, cancelled: true, ...(k ? { readAt: k.readAt } : {}) },
      kept: k,
    }
  }
  if (!pending && !failed) {
    const done = asked.map((q) => q.data)
    // a cached read is shared by every panel that sent the same request, so its frames are named by the request this
    // panel sent (a comparison's "A~cmp" is never another panel's "A")
    const merged: PanelResult = {
      frames: asked.flatMap((q) => (q.data?.frames ?? []).map((f) => (q.refId === undefined || f.refId === q.refId ? f : { ...f, refId: q.refId }))),
      moreSeries: done.reduce((n, d) => n + (d?.moreSeries ?? 0), 0),
      logs: done.flatMap((d) => d?.logs ?? []),
      logsTruncated: done.some((d) => d?.logsTruncated),
      outOfScope: [...new Set(done.flatMap((d) => d?.outOfScope ?? []))],
    }
    const took: Record<string, number> = {}
    // of several clusters the slowest of a query's reads
    for (const q of asked) if (q.refId !== undefined && q.data?.tookMs !== undefined) took[q.refId] = Math.max(took[q.refId] ?? 0, q.data.tookMs)
    if (Object.keys(took).length > 0) merged.took = took
    const traces = done.flatMap((d) => d?.traces ?? [])
    if (done.some((d) => d?.traces !== undefined)) merged.traces = traces
    const hiddenSpans = done.reduce((n, d) => n + (d?.hiddenSpans ?? 0), 0)
    if (hiddenSpans > 0) merged.hiddenSpans = hiddenSpans
    // "Load more" asks one search again, so it is kept only when the table is that one search's answer
    const searches = done.filter((d) => d?.search)
    if (searches.length === 1 && done.filter((d) => d?.traces !== undefined).length === 1) merged.search = searches[0]?.search
    // of several, each row opens on its own search's cluster and store
    else if (merged.traces) merged.traces = done.flatMap((d) => (d?.traces ?? []).map((t) => (d?.search ? { ...t, from: { cluster: d.search.cluster, source: d.search.source } } : t)))
    const trace = done.find((d) => d?.trace)?.trace
    if (trace) merged.trace = trace
    const warnings = warningsOf(done.flatMap((d) => d?.warnings ?? []))
    if (warnings.length > 0) merged.warnings = warnings
    const infos = warningsOf(done.flatMap((d) => d?.infos ?? []))
    if (infos.length > 0) merged.infos = infos
    const costs = done.flatMap((d) => (d?.cost ? [d.cost] : []))
    if (costs.length > 0) merged.costs = costs
    const readAt = asked.length > 0 ? Math.min(...asked.map((q) => q.dataUpdatedAt)) : undefined
    const readKey = asked.map((q) => q.dataUpdatedAt).join(',')
    merged.readKey = readKey
    k = readAt === undefined ? null : { result: merged, readAt, readKey, ...(view === undefined ? {} : { view }) }
    return {
      read: { result: merged, loading: false, refreshing: false, unavailable: asked.length > 0 && done.every((d) => d?.unavailable), ...(readAt === undefined ? {} : { readAt, readKey }) },
      kept: k,
    }
  }
  // a refusal takes down what the panel held, as the query cache takes down a read's (services/refusedDown): neither a
  // later failure nor the panel's menu (CSV) gives the answer of the access the person had
  if (failed) k = dropsHeldOnRefusal(failed.error, k)
  if (failed && k) k = { ...k, failure: { error: failed.error, at: failed.errorUpdatedAt } }
  const failure = k?.failure
  return {
    read: {
      result: k?.result ?? null,
      loading: pending && !k,
      refreshing: pending && !!k,
      error: failed ? failed.error : failure?.error,
      unavailable: false,
      ...(k ? { readAt: k.readAt, readKey: k.readKey } : {}),
      ...(failure ? { failedAt: failure.at } : {}),
    },
    kept: k,
  }
}

// what names a cluster's series, of a request asked of several
const originOf = (r: PanelRequest): FrameOrigin | undefined =>
  r.kind === 'prometheus' && r.clusterName !== undefined ? { cluster: { id: r.cluster, name: r.clusterName }, legend: r.legend, expr: r.expr } : undefined

const asOneCluster = (reads: ReadSnapshot[]): ReadSnapshot[] => reads.map((q) => ({ ...q, from: undefined }))

/**
 * A panel asked of several clusters. What is drawn is put together cluster by cluster (and mark by mark: the panel's own
 * series, the comparison's, a pinned value's): a cluster's series change once all its queries are in, so no expression
 * meets a half-read cluster; a cluster still read or failed keeps the series it gave before, and one that fails is said
 * beside the drawing, never as the panel's failure. A refusal takes down that cluster's series alone. With no cluster's
 * answer the panel reads as one cluster's would, and a query the store does not take (400) is the panel's failure.
 * readKey changes with what is drawn, a cluster leaving or going old included.
 */
function severalReadOf(kept: Kept | null, reads: ReadSnapshot[], view?: string): { read: PanelRead; kept: Kept | null } {
  const k = kept && (view === undefined || kept.view === view) ? kept : null
  const asked = reads.filter((q) => !q.skipped)
  const failed = asked.filter((q) => q.failed)
  if (failed.some((q) => statusOf(q.error) === 400)) return panelReadOf(kept, asOneCluster(reads), view)
  const refused = new Set(failed.filter((q) => isForbiddenError(q.error)).map((q) => q.from?.cluster.id))
  const unitOf = (cluster: string | undefined, refId: string): string => `${cluster ?? ''}${markOf(refId)}`
  const units = new Map<string, ReadSnapshot[]>()
  for (const q of asked) {
    if (refused.has(q.from?.cluster.id)) continue
    const unit = unitOf(q.from?.cluster.id, q.refId ?? '')
    units.set(unit, [...(units.get(unit) ?? []), q])
  }
  const reading = (q: ReadSnapshot): boolean => q.pending && !q.stopped
  const pending = asked.some(reading)
  const answered = asked.filter((q) => !q.failed && q.data)
  const notes: ClusterNote[] = []
  const note = (n: ClusterNote) => { if (!notes.some((x) => x.cluster === n.cluster)) notes.push(n) }
  for (const q of failed) if (q.from) note(clusterNote(q.from.cluster, q.error))
  for (const q of answered) if (q.from && q.data?.unavailable) note({ cluster: q.from.cluster.id, name: q.from.cluster.name, kind: 'noPrometheus' })
  if (answered.length > 0) for (const q of asked) if (q.stopped && q.from && !q.data) note({ cluster: q.from.cluster.id, name: q.from.cluster.name, kind: 'cancelled' })

  // what each unit draws: its reads' answer, the one before, or nothing yet
  const state: Record<string, Unit> = {}
  const stale = new Set<string>()
  const key: string[] = []
  const series = new Map<string, Frame[]>()
  const current: ReadSnapshot[] = []
  for (const [unit, own] of units) {
    const whole = own.every((q) => !q.failed && q.data && !reading(q))
    const heldFrames = k?.units?.[unit] ? k.result.frames.filter((f) => unitOf(f.of?.id, f.refId) === unit) : null
    if (!whole && heldFrames) {
      const before = k!.units![unit]
      const old = before.stale || own.some((q) => q.failed || q.stopped)
      // what was said stays while the next read is on its way
      const said = notes.find((n) => n.cluster === own[0].from?.cluster.id) ?? before.note
      state[unit] = { at: before.at, stale: old, ...(old && said ? { note: said } : {}) }
      series.set(unit, heldFrames)
      if (old) stale.add(unit)
      key.push(`m:${unit}=${old ? 'old' : 'held'}@${before.at}`)
      continue
    }
    // a cluster with nothing drawn before shows all of its queries or none: a half (errors missing beside calls) misleads
    if (!whole) continue
    const got = own
    current.push(...got)
    state[unit] = { at: Math.min(...got.map((q) => q.dataUpdatedAt)), stale: false }
    series.set(unit, got.flatMap((q) => (q.from ? clusterResult(q.data!, q.from) : q.data!).frames.map((f) => (q.refId === undefined || f.refId === q.refId ? f : { ...f, refId: q.refId }))))
    key.push(`m:${unit}=read`, ...got.map((q) => String(q.dataUpdatedAt)))
  }
  // in the requests' order, so a series keeps its place (and colour) while a cluster is read again
  const all = asked.flatMap((q) => (series.get(unitOf(q.from?.cluster.id, q.refId ?? '')) ?? []).filter((f) => f.refId === q.refId))
  const staleClusters = [...new Set(asked.filter((q) => stale.has(unitOf(q.from?.cluster.id, q.refId ?? ''))).map((q) => q.from!.cluster.id))]
  for (const s of Object.values(state)) if (s.note) note({ ...s.note })
  for (const n of notes) {
    const old = Object.entries(state).filter(([unit, s]) => s.stale && unit.split('~')[0] === n.cluster).map(([, s]) => s.at)
    if (old.length > 0) n.oldSince = Math.min(...old)
  }
  const readKey = key.join(',')

  if (answered.length === 0) {
    // every cluster refused is the panel's refusal, which takes down what was held
    const others = reads.filter((q) => !(q.failed && isForbiddenError(q.error)))
    if (failed.length === asked.length && others.length === reads.length - asked.length) return panelReadOf(kept, asOneCluster(reads), view)
    const frames = k?.result.frames.filter((f) => !refused.has(f.of?.id)) ?? []
    const held: Kept | null = k && (refused.size === 0 || frames.length > 0) ? { ...k, readKey: readKey || k.readKey, units: state, result: { ...k.result, frames, readKey: readKey || k.readKey } } : null
    const extra = { clusterNotes: notes, ...(staleClusters.length > 0 ? { staleClusters } : {}) }
    if (pending) {
      return {
        read: { result: held?.result ?? null, loading: !held, refreshing: !!held, unavailable: false, ...(held ? { readAt: held.readAt, readKey: held.readKey } : {}), ...extra },
        kept: held,
      }
    }
    const one = panelReadOf(held, asOneCluster(failed.length > 0 ? others : reads), view)
    return { read: { ...one.read, ...extra }, kept: one.kept }
  }
  // nothing was read of any cluster that could be (no Prometheus on one, another failed): a failure, not "No data"
  if (!pending && all.length === 0 && current.every((q) => q.data?.unavailable)) {
    if (failed.length > 0) return { read: { result: null, loading: false, refreshing: false, error: failed[0].error, unavailable: false, clusterNotes: notes }, kept: null }
    if (asked.some((q) => q.stopped)) return { read: { result: null, loading: false, refreshing: false, unavailable: false, cancelled: true, clusterNotes: notes }, kept: null }
  }
  const drawn = panelReadOf(null, asOneCluster(current.map((q) => ({ ...q, pending: false, data: q.from ? clusterResult(q.data!, q.from) : q.data }))), view)
  const merged = drawn.read.result as PanelResult
  const capped = capSeries(all)
  const result: PanelResult = { ...merged, frames: capped.frames, moreSeries: merged.moreSeries + capped.more, readKey }
  const times = Object.values(state).map((s) => s.at)
  const readAt = times.length > 0 ? Math.min(...times) : undefined
  const draws = result.frames.length > 0
  const at = readAt === undefined ? {} : { readAt, readKey }
  return {
    read: {
      result: pending && !draws ? null : result,
      loading: pending && !draws,
      refreshing: pending && draws,
      // no Prometheus anywhere is the panel's own state
      unavailable: !pending && failed.length === 0 && answered.every((q) => q.data?.unavailable),
      ...at,
      clusterNotes: notes,
      ...(staleClusters.length > 0 ? { staleClusters } : {}),
    },
    kept: readAt !== undefined && (draws || !pending) ? { result, readAt, readKey, units: state, ...(view === undefined ? {} : { view }) } : null,
  }
}

/**
 * A panel's answer: its requests read through the query cache, so two panels sending the same request share one read.
 * Nothing is asked while `enabled` is off — a panel off the screen, a hidden tab, a width not yet measured. view names
 * what the screen reads apart from the time (Explore's query and range, a dashboard panel's panelView): a new one keeps
 * no answer of the one before.
 */
export function usePanelResult(requests: PanelRequest[], enabled: boolean, view?: string): PanelRead {
  const reads = useQueries({
    queries: requests.map((r) => ({
      queryKey: requestKey(r),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const start = performance.now()
        const answer = await runRequest(r, signal)
        return { ...answer, tookMs: Math.round(performance.now() - start - (answer.busyWaitMs ?? 0)) }
      },
      enabled: enabled && r.kind !== 'skipped',
      staleTime: Infinity,
      gcTime: 120_000,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    })),
  })
  const kept = useRef<Kept | null>(null)
  const { read, kept: next } = panelReadOf(kept.current, reads.map((q, i) => ({
    from: originOf(requests[i]),
    skipped: requests[i].kind === 'skipped',
    refId: requests[i].refId,
    pending: q.isPending || q.isFetching,
    stopped: enabled && requests[i].kind !== 'skipped' && q.isPending && q.fetchStatus === 'idle',
    failed: q.isError,
    data: q.data as RequestResult | undefined,
    error: q.error,
    dataUpdatedAt: q.dataUpdatedAt,
    errorUpdatedAt: q.errorUpdatedAt,
  })), view)
  kept.current = next
  // a cancel aborts the reads on their way and puts each back as it was before it: an answer it had stays, one it had not
  // is stopped (the panel says it was cancelled and Try again reads it)
  const queryClient = useQueryClient()
  const cancel = () => { for (const r of requests) if (r.kind !== 'skipped') void queryClient.cancelQueries({ queryKey: requestKey(r) }) }
  const failedAt = Math.max(0, ...reads.filter((q) => q.isError).map((q) => q.errorUpdatedAt))
  if (read.cancelled) return { ...read, cancel, retry: () => { for (const q of reads) if (q.isPending && q.fetchStatus === 'idle') void q.refetch() } }
  if (!read.error) return { ...read, cancel }
  return {
    ...read,
    cancel,
    errorAt: failedAt || undefined,
    retry: () => { for (const q of reads) if (q.isError) void q.refetch() },
  }
}
