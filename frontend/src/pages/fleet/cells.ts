import { isClusterGone } from '@/utils/clusterGone'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'

// What one cell of the Fleet table says. A read that did not answer is never drawn as 0.

export type CellState = 'refused' | 'forbidden' | 'unreachable' | 'rateLimited' | 'noAnswer' | 'failed' | 'notCounted' | 'loading' | 'notRead' | 'none'
export type Cell = { text: string; estimated?: boolean; partial?: boolean } | { state: CellState }

// The words of a failed read by its status: no answer at all is the cluster's silence, a 502 or 504 the store's.
export function failureState(error: unknown): CellState {
  if (isClusterCredentialsRefused(error)) return 'refused'
  const status = (error as { response?: { status?: number } } | null)?.response?.status
  if (status === 403) return 'forbidden'
  if (status === 429) return 'rateLimited'
  if (status === undefined || status === 503) return 'unreachable'
  if (status === 502 || status === 504) return 'noAnswer'
  // the cluster serves no Prometheus: an empty cell, as a cluster with no series. A cluster that is gone is no such answer.
  if (status === 404 && !isClusterGone(error)) return 'none'
  return 'failed'
}

type Read<T> = { data?: T; error: unknown; isLoading: boolean; isPending?: boolean }

export function countCell(
  read: Read<{ node_count: number | null; pod_count: number | null; refused?: string[]; estimated?: string[]; partial?: string[] }>,
  kind: 'nodes' | 'pods',
): Cell {
  if (read.error) return { state: failureState(read.error) }
  if (!read.data) return { state: read.isLoading ? 'loading' : 'none' }
  const n = kind === 'nodes' ? read.data.node_count : read.data.pod_count
  if (typeof n === 'number') return { text: n.toLocaleString('en-US'), estimated: read.data.estimated?.includes(kind), partial: read.data.partial?.includes(kind) }
  return { state: read.data.refused?.includes(kind) ? 'forbidden' : 'notCounted' }
}

export function percentCell(read: Read<{ available: boolean; results: Array<{ value: number | null }> }>): Cell {
  if (read.error) return { state: failureState(read.error) }
  // pending also while it waits for the cluster's counts to be asked
  if (!read.data) return { state: read.isPending ? 'loading' : 'none' }
  const value = read.data.available ? read.data.results[0]?.value : null
  return typeof value === 'number' ? { text: `${value.toFixed(1)}%` } : { state: 'none' }
}

// counts_by_cluster has a key for each cluster whose alerts the person reads, 0 included: no key is no permission.
export function alertsCell(read: Read<{ counts_by_cluster?: Record<string, number> }>, cluster: string, asked: boolean): Cell {
  if (!asked) return { state: 'notRead' }
  if (read.error) return { state: failureState(read.error) }
  if (!read.data) return { state: read.isLoading ? 'loading' : 'none' }
  const by = read.data.counts_by_cluster
  if (!by) return { state: 'none' }
  return cluster in by ? { text: by[cluster].toLocaleString('en-US') } : { state: 'forbidden' }
}
