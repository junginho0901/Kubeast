// The pods of several clusters as one table: each cluster is read on its own and the pages are merged here, in the
// order the server sorts each of them (k8s-service pods_page.go: sortPodRows, foldCompare, apiOrder).

import type { PodListRow, PodPage } from '@/services/api'
import { isClusterGone } from '@/utils/clusterGone'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'

export const MAX_TABLE_CLUSTERS = 10
export const ROWS_PER_CLUSTER = 500
export const READS_AT_ONCE = 3
export const READ_TIMEOUT_MS = 12_000

export const SORT_KEYS = ['health', 'name', 'ready', 'status', 'restarts', 'node_name', 'age'] as const
export type ResourceSort = (typeof SORT_KEYS)[number]
export type SortDir = 'asc' | 'desc'

export type TableRow = PodListRow & { cluster: string }

const HEALTH_RANK = { ok: 0, warn: 1, error: 2 } as const

const order = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0)
const bytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const lower = (c: number) => (c >= 65 && c <= 90 ? c + 32 : c)

/** ASCII letters without case, then exactly. */
export function foldCompare(a: string, b: string): number {
  for (let i = 0; i < a.length && i < b.length; i++) {
    const c = order(lower(a.charCodeAt(i)), lower(b.charCodeAt(i)))
    if (c !== 0) return c
  }
  return order(a.length, b.length) || bytes(a, b)
}

/** The order the API lists pods in: by the store key "namespace/name". */
export const apiOrder = (a: PodListRow, b: PodListRow) => bytes(`${a.namespace}/${a.name}`, `${b.namespace}/${b.name}`)

const readyRatio = (ready: string) => {
  const [r, c] = ready.split('/').map(Number)
  return c ? r / c : 0
}

/** When the row was made, without this computer's clock; a row with no time is as young as can be (age 0 to the server). */
const madeAt = (createdAt: string) => {
  const made = Date.parse(createdAt)
  return Number.isNaN(made) ? Number.MAX_SAFE_INTEGER : made
}

/** The server's order of two rows, by the column, ties in the API's order (never turned by the direction). */
export function compareRows(sort: ResourceSort, dir: SortDir) {
  const sign = dir === 'desc' ? -1 : 1
  const column = (a: PodListRow, b: PodListRow): number => {
    switch (sort) {
      case 'name': return foldCompare(a.name, b.name)
      case 'ready': return order(readyRatio(a.ready), readyRatio(b.ready))
      case 'status': return foldCompare(a.status, b.status)
      case 'restarts': return order(a.restart_count, b.restart_count)
      case 'node_name': return foldCompare(a.node_name, b.node_name)
      // youngest first
      case 'age': return order(madeAt(b.created_at), madeAt(a.created_at))
      // errors first, then warnings
      case 'health': return order(HEALTH_RANK[b.health ?? 'ok'], HEALTH_RANK[a.health ?? 'ok'])
    }
  }
  return (a: PodListRow, b: PodListRow): number => column(a, b) * sign || apiOrder(a, b)
}

export type Failure = 'forbidden' | 'tooMany' | 'busy' | 'unreachable' | 'noAnswer' | 'rateLimited' | 'notFound' | 'credentialsRefused' | 'failed'

export type Outcome =
  | { kind: 'loading' }
  | { kind: 'busy' }
  | { kind: 'ok'; page: PodPage }
  | { kind: 'update' }
  | { kind: 'failed'; state: Failure; about?: number; max?: number }

type ReadError = { code?: string; response?: { status?: number; data?: { detail?: unknown; code?: unknown; about?: unknown; max?: unknown } } } | null

export function failureOf(error: unknown): Extract<Outcome, { kind: 'failed' }> {
  const e = error as ReadError
  const status = e?.response?.status
  const data = e?.response?.data
  const of = (state: Failure) => ({ kind: 'failed' as const, state })
  if (status === 403) return of('forbidden')
  if (status === 422 && data?.code === 'too_many_pods') {
    return { ...of('tooMany'), about: typeof data.about === 'number' ? data.about : undefined, max: typeof data.max === 'number' ? data.max : undefined }
  }
  if (status === 503) return of(data?.code === 'busy' ? 'busy' : 'unreachable')
  if (status === 504 || (status === undefined && (e?.code === 'ECONNABORTED' || e?.code === 'ETIMEDOUT'))) return of('noAnswer')
  if (status === 429) return of('rateLimited')
  if (isClusterGone(error)) return of('notFound')
  if (isClusterCredentialsRefused(error)) return of('credentialsRefused')
  return of('failed')
}

export const isBusy = (error: unknown) => failureOf(error).state === 'busy'

type Read = { data?: PodPage; error: unknown; isPending: boolean; isFetching?: boolean; failureReason?: unknown }

export function outcomeOf(read: Read): Outcome {
  // a read that had rows before keeps the last error while it is asked again
  if (read.error) return read.isFetching && isBusy(read.error) ? { kind: 'busy' } : failureOf(read.error)
  // waiting for the next try of a busy server
  if (read.isPending) return read.failureReason && isBusy(read.failureReason) ? { kind: 'busy' } : { kind: 'loading' }
  if (!read.data?.passive) return { kind: 'update' }
  return { kind: 'ok', page: read.data }
}

/** A cluster whose rows are not (all) in the table for a reason other than the 500 first ones. */
export const notInTable = (o: Outcome) => o.kind === 'failed' || o.kind === 'update'

/**
 * The merged rows, and where their order stops being the whole order: a cluster that sent only its first rows has
 * nothing below its last one, so rows past the earliest such last row may stand beside missing ones.
 */
export function mergeRows(clusters: Array<{ id: string; outcome: Outcome }>, sort: ResourceSort, dir: SortDir) {
  const compare = compareRows(sort, dir)
  const rows: TableRow[] = []
  const truncated: string[] = []
  let cut: PodListRow | undefined
  for (const { id, outcome } of clusters) {
    if (outcome.kind !== 'ok') continue
    const { items, total } = outcome.page
    for (const item of items) rows.push({ ...item, cluster: id })
    const last = items[items.length - 1]
    if (total > items.length && last) {
      truncated.push(id)
      if (!cut || compare(last, cut) < 0) cut = last
    }
  }
  // a stable sort: equal rows of two clusters keep the clusters' order
  rows.sort(compare)
  let boundary = rows.length
  if (cut) {
    const at = rows.findIndex((r) => compare(r, cut) > 0)
    if (at >= 0) boundary = at
  }
  return { rows, boundary, truncated }
}

/** The cluster ids of ?clusters=: trimmed, no empty, no repeat, in the address's order. */
export function parseClusters(raw: string | null): string[] {
  return [...new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean))]
}

/** At most `max` jobs at once; one whose signal ended while it waited is never started. */
export function createLimiter(max: number) {
  let running = 0
  const waiting: Array<() => void> = []
  return async function run<T>(signal: AbortSignal, job: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    if (running < max) running++
    else {
      await new Promise<void>((resolve) => waiting.push(resolve))
    }
    try {
      signal.throwIfAborted()
      return await job()
    } finally {
      // the place goes to the next in line, else it is free
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
