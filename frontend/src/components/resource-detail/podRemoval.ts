import { api } from '@/services/api'

// How a pod is removed from the screens that delete one (the drawer and Cluster View). Delete asks the API server to
// delete; Evict asks it to evict, which keeps to PodDisruptionBudgets; Force delete (only a pod stuck Terminating) has the
// API server forget the pod at once.
export type PodRemovalMode = 'delete' | 'evict' | 'force'

/**
 * A pod that is Terminating offers Force delete in place of Evict, once its grace period is over (`graceOver`); while it
 * waits for its containers to stop normally only Delete is offered. Any other pod never offers Force delete.
 */
export function podRemovalModes(terminating: boolean, graceOver = true): PodRemovalMode[] {
  if (!terminating) return ['delete', 'evict']
  return graceOver ? ['delete', 'force'] : ['delete']
}

/** True when the deletion time of a pod has come, or is not known: a pod whose grace period is still running is not stuck. */
export function graceIsOver(deletionTimestamp: unknown, now: number): boolean {
  if (typeof deletionTimestamp !== 'string' || deletionTimestamp === '') return true
  const at = Date.parse(deletionTimestamp)
  return Number.isNaN(at) || at <= now
}

/**
 * The mode a pod may be removed by: one it does not offer (the pod stopped being Terminating) is Delete. An Evict the
 * cluster refused the caller stays the chosen mode: it is shut (removalShut) and the person picks Delete themselves, since
 * Delete does not keep to PodDisruptionBudgets and must never be a choice the screen made.
 */
export function allowedMode(mode: PodRemovalMode, terminating: boolean, graceOver = true): PodRemovalMode {
  return podRemovalModes(terminating, graceOver).includes(mode) ? mode : 'delete'
}

/** True when the chosen way cannot be run: Evict after the cluster refused the caller an eviction. */
export function removalShut(mode: PodRemovalMode, evictRefused: boolean): boolean {
  return mode === 'evict' && evictRefused
}

/** A creation time (an ISO text) in unix seconds, the form the server compares; undefined when it is not one. */
export function createdSecondsOf(value: unknown): number | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : Math.floor(ms / 1000)
}

/** Whether the window knows which pod it was opened on: known (its creation time), reading (not read yet), unknown (the read failed or gave none). */
export type SeenState = 'known' | 'reading' | 'unknown'

export function seenState(created: number | undefined, reading: boolean): SeenState {
  if (created !== undefined) return 'known'
  return reading ? 'reading' : 'unknown'
}

const PODREPLACED = 'This pod was replaced after you chose it'

/** The server's refusal of a removal that named the pod it was shown, when a pod of the same name is another one now. */
export function podReplacedOf(err: unknown): boolean {
  const r = (err as Failure)?.response
  return r?.status === 409 && r.data?.detail === PODREPLACED
}

/** A pod is Terminating when its row says so or its object carries a deletion time. */
export function isTerminating(status: string | null | undefined, deletionTimestamp?: unknown): boolean {
  return status === 'Terminating' || (typeof deletionTimestamp === 'string' && deletionTimestamp !== '')
}

type Owner = { controller?: boolean | null }

/** True when no controller owns the pod: removing it, by Delete or by Evict, leaves nothing to create it again. */
export function hasNoController(owners: ReadonlyArray<Owner> | null | undefined): boolean {
  return !(owners ?? []).some((o) => o.controller !== false)
}

/** A PodDisruptionBudget did not allow the eviction now: the API server's words, and the budget's name when they carry it. */
export interface PdbBlock {
  message: string
  pdb: string | null
}

type Failure = { response?: { status?: number; data?: { detail?: unknown; code?: unknown; pdb?: unknown } } } | null | undefined

/** The refusal of a budget in a failed Evict (409 with code pdb_blocked); null for any other failure. */
export function pdbBlockOf(err: unknown): PdbBlock | null {
  const r = (err as Failure)?.response
  if (r?.status !== 409 || r.data?.code !== 'pdb_blocked') return null
  return {
    message: typeof r.data.detail === 'string' ? r.data.detail : '',
    pdb: typeof r.data.pdb === 'string' && r.data.pdb ? r.data.pdb : null,
  }
}

/** The cluster's own words when it refused the caller (403), else null: the choice that was refused is the one shut. */
export function refusalOf(err: unknown): string | null {
  const r = (err as Failure)?.response
  if (r?.status !== 403) return null
  return typeof r.data?.detail === 'string' && r.data.detail ? r.data.detail : 'Forbidden'
}

/** Asks the server for the removal. Evict that a budget refuses throws as the server answered: nothing goes on to a delete. */
export async function removePod(mode: PodRemovalMode, namespace: string, name: string, created?: number, cluster?: string): Promise<void> {
  if (mode === 'evict') return api.evictPod(namespace, name, created, cluster)
  return api.deletePod(namespace, name, mode === 'force', created, cluster)
}
