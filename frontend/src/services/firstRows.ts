import { hashKey, type QueryClient, type QueryFunctionContext, type QueryKey } from '@tanstack/react-query'
import { LIST_STATUS_EVENT, type ListStatusDetail } from './api/client'
import type { ClusterFeatures } from './api/types'
import { getCurrentClusterID } from './clusterRef'
import { firstRowsEnabled } from '@/utils/features'

// A list of a kind whose live lists share a watch can take its first rows from the socket its watch is on
// (features.sharedWatch.firstRows): its REQUEST says rows, the server answers RESYNC{rows} of a turn n, then the rows in
// one ROWS or more (a long list in parts, joined here) and ROWS_END{count} of that turn, and the list is not read.
// ROWS_NONE (also for a list too long to send that way), an error, a closed socket, a count that differs or a wait past
// its time reads the list as before.

// How long a list waits for the first frame of its watch before it reads itself. A crowd's joins wait their turns of
// the server's access checks (about 7 s for 1 400 of them); a read would wait in the same turns, so it gains nothing sooner.
export const FIRST_FRAME_WAIT_MS = 15_000
// How long a list waits for the rows of the turn its RESYNC opened before it reads itself: the server's one read of the
// list, then its write of every row.
export const FIRST_ROWS_WAIT_MS = 20_000

const READS_FIRST_ROWS = Symbol('readsFirstRows')

type Outcome = unknown[] | 'read' | 'gone'
type Waiter = { settle: (outcome: Outcome) => void; time: () => void }

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The switch as /cluster/features of the selected cluster says it, read from the cache: an answer not yet in is off.
export function firstRowsOn(client: QueryClient): boolean {
  return firstRowsEnabled(client.getQueryData<ClusterFeatures>(['cluster-features', getCurrentClusterID()]))
}

// What one list's watch on this socket has said of its first rows, and the reads waiting for them.
class Follow {
  holders = 0
  // a frame of this watch has come on this socket
  answered: boolean
  // the n of the last RESYNC{rows}; frames of its first rows that name another are left
  turn = 0
  open = false
  openedAt = 0
  // the rows of the open turn: null once a part of them was not a list
  parts: unknown[] | null | undefined
  last: unknown
  waiters = new Set<Waiter>()
  readonly spread: () => number

  constructor(answered: boolean, spread: () => number) {
    this.answered = answered
    this.spread = spread
  }

  settle(outcome: Outcome) {
    const waiting = [...this.waiters]
    this.waiters.clear()
    for (const waiter of waiting) waiter.settle(outcome)
  }

  // Each list feeding one query gives it the same frame.
  frame(message: any) {
    if (message === this.last) return
    this.last = message
    const type = message?.type
    const n = typeof message?.n === 'number' ? message.n : 0
    if (type === 'RESYNC' && message.data?.rows === true) {
      this.answered = true
      this.turn = n
      this.open = true
      this.openedAt = Date.now()
      this.parts = undefined
      for (const waiter of this.waiters) waiter.time()
      return
    }
    if (type === 'ROWS') {
      if (!this.open || n !== this.turn) return
      this.parts = Array.isArray(message.data) && this.parts !== null ? [...(this.parts ?? []), ...message.data] : null
      return
    }
    if (type === 'ROWS_END') {
      if (!this.open || n !== this.turn) return
      const rows = this.parts
      const count = message.data?.count
      this.open = false
      this.parts = undefined
      this.settle(Array.isArray(rows) && typeof count === 'number' && rows.length === count ? rows : 'read')
      return
    }
    if (type === 'ROWS_NONE') {
      if (n !== this.turn) return
      this.answered = true
      this.open = false
      this.parts = undefined
      this.settle('read')
      return
    }
    if (type === 'DATA') {
      // a watch whose first frame is a change sends no rows: a server that does not know them
      if (!this.answered) {
        this.answered = true
        this.settle('read')
      }
      return
    }
    // a RESYNC without rows, a refusal and any other frame: the rows are not coming
    this.answered = type !== 'ERROR'
    this.open = false
    this.parts = undefined
    this.settle('read')
  }

  socketClosed() {
    this.answered = false
    this.turn = 0
    this.open = false
    this.parts = undefined
    this.last = undefined
    this.settle('read')
  }

  wait(signal: AbortSignal): Promise<Outcome> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const onAbort = () => waiter.settle('gone')
      const waiter: Waiter = {
        settle: (outcome) => {
          if (timer !== undefined) clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          this.waiters.delete(waiter)
          resolve(outcome)
        },
        time: () => {
          if (timer !== undefined) clearTimeout(timer)
          const left = this.open ? this.openedAt + FIRST_ROWS_WAIT_MS - Date.now() : FIRST_FRAME_WAIT_MS
          timer = setTimeout(() => waiter.settle('read'), Math.max(0, left))
        },
      }
      if (signal.aborted) return resolve('gone')
      signal.addEventListener('abort', onAbort)
      this.waiters.add(waiter)
      waiter.time()
    })
  }
}

// One per query whose list asked for its first rows.
const follows = new Map<string, Follow>()

// The address of a list's own read that failed, per query, while no read of it has answered since. The failure is the
// list's status (services/listStatusStore, "Could not load …"), which a read that answers clears; first rows answer the
// list without a read, so they clear it the same way.
const failedReads = new Map<string, string>()

const failedReadUrl = (error: unknown): string | undefined => {
  const failure = error as { code?: unknown; config?: { url?: unknown } } | null
  if (failure?.code === 'ERR_CANCELED') return undefined
  const url = failure?.config?.url
  return typeof url === 'string' && url !== '' ? url : undefined
}

// The read of a list that follows its first rows, keeping the address of a failed one.
async function readKept<T>(hash: string, read: () => Promise<T>): Promise<T> {
  try {
    const data = await read()
    failedReads.delete(hash)
    return data
  } catch (error) {
    const url = failedReadUrl(error)
    if (url !== undefined && follows.has(hash)) failedReads.set(hash, url)
    throw error
  }
}

// First rows placed in a list whose own read failed answer that read's list as a read would: the same event the API
// client sends for a read that answered, which the list status store takes (this module does not load the store).
function rowsAnswered(hash: string) {
  const url = failedReads.get(hash)
  if (url === undefined) return
  failedReads.delete(hash)
  const detail: ListStatusDetail = { url, state: 'ok', cluster: getCurrentClusterID() }
  try {
    window.dispatchEvent(new CustomEvent(LIST_STATUS_EVENT, { detail }))
  } catch { /* non-browser */ }
}

// Taken by a list that asked for its first rows, from before its REQUEST until it stops following. answered: a frame of
// the same watch came on this socket already, so no RESYNC comes for this REQUEST. spread: the wait before an open list's
// read, as a RESYNC's.
export function followFirstRows(queryKey: QueryKey, options: { answered: boolean; spread: () => number }) {
  const hash = hashKey(queryKey)
  let follow = follows.get(hash)
  if (!follow) {
    follow = new Follow(options.answered, options.spread)
    follows.set(hash, follow)
  }
  follow.holders += 1
  const mine = follow
  let stopped = false
  return {
    frame: (message: unknown) => mine.frame(message),
    socketClosed: () => mine.socketClosed(),
    stop() {
      if (stopped) return
      stopped = true
      mine.holders -= 1
      if (mine.holders > 0) return
      if (follows.get(hash) === mine) {
        follows.delete(hash)
        failedReads.delete(hash)
      }
      mine.settle('gone')
    },
  }
}

// The frames of a list's first rows, which change no row by themselves.
export const isFirstRowsFrame = (message: any): boolean =>
  message?.type === 'ROWS' || message?.type === 'ROWS_END' || message?.type === 'ROWS_NONE'

// Whether the query under queryKey reads through rowsFirst, so its list may ask for its first rows.
export function readsFirstRows(client: QueryClient, queryKey: QueryKey): boolean {
  const queryFn = client.getQueryCache().find({ queryKey, exact: true })?.options.queryFn as any
  return typeof queryFn === 'function' && queryFn[READS_FIRST_ROWS] === true
}

// A list query's read that takes the first rows its watch brings, and reads with `read` when none come. With the switch
// off it is `read`, called at once. Its useQuery runs before the watch of the same drawing asks, so it looks one task
// later. A list that asked goes by its frames whatever a later features answer says. An open list's read after a RESYNC
// waits as that RESYNC's read would; a first one reads at once.
export function rowsFirst<T>(read: () => Promise<T>): (context: QueryFunctionContext) => Promise<T> {
  const queryFn = async (context: QueryFunctionContext): Promise<T> => {
    const hash = hashKey(context.queryKey)
    if (!follows.has(hash)) {
      if (!firstRowsOn(context.client)) return read()
      await nextTask()
    }
    const follow = follows.get(hash)
    if (!follow || (follow.answered && !follow.open)) return readKept(hash, read)
    const { signal } = context
    const outcome = await follow.wait(signal)
    if (Array.isArray(outcome)) {
      rowsAnswered(hash)
      return outcome as T
    }
    if (outcome === 'gone') await nextTask()
    else if (context.client.getQueryCache().get(hash)?.state.data !== undefined) await sleep(follow.spread())
    if (signal.aborted) throw new Error('the list stopped waiting for its rows')
    return readKept(hash, read)
  }
  return Object.assign(queryFn, { [READS_FIRST_ROWS]: true })
}
