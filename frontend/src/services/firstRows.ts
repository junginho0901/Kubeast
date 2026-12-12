import { focusManager, hashKey, type QueryClient, type QueryFunctionContext, type QueryKey } from '@tanstack/react-query'
import { LIST_STATUS_EVENT, type ListStatusDetail } from './api/client'
import type { ClusterFeatures } from './api/types'
import { getCurrentClusterID } from './clusterRef'
import { firstRowsEnabled } from '@/utils/features'
import { listUrlOfWatchPath } from '@/utils/forbiddenResource'

// A list of a kind whose live lists share a watch can take its first rows from the socket its watch is on
// (features.sharedWatch.firstRows): its REQUEST says rows, the server answers RESYNC{rows} of a turn n, then the rows in
// one ROWS or more (a long list in parts, joined here) and ROWS_END{count} of that turn, and the list is not read.
// ROWS_NONE (also for a list too long to send that way), an error, a closed socket, a count that differs or a wait past
// its time reads the list as before. A list whose watch was refused (an ERROR frame: the limit, the grant, a watch that
// failed) and a list on a socket that has carried no frame since it opened read at once, as before the first rows.

// How long a list waits for the first frame of its watch before it reads itself. A crowd's joins wait their turns of
// the server's access checks (about 7 s for 1 400 of them); a read would wait in the same turns, so it gains nothing sooner.
export const FIRST_FRAME_WAIT_MS = 15_000
// How long a list waits for the rows of the turn its RESYNC opened before it reads itself: the server's one read of the
// list, then its write of every row.
export const FIRST_ROWS_WAIT_MS = 20_000

const READS_FIRST_ROWS = Symbol('readsFirstRows')

// read: the read goes as a RESYNC's would (an open list's after the spread); now: at once
type Outcome = unknown[] | 'read' | 'now' | 'gone'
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
  // the last frame of this watch on this socket was an ERROR: no rows come until the server answers it otherwise (a
  // REQUEST asked again, a watch it starts again) or the socket closes, so a read goes at once
  refused: boolean
  // the open socket has carried no frame since it opened, for watchMultiplexer's SILENT_OPEN_MS
  readonly silent: () => boolean
  // the n of the last RESYNC{rows}; frames of its first rows that name another are left
  turn = 0
  open = false
  openedAt = 0
  // the rows of the open turn: null once a part of them was not a list
  parts: unknown[] | null | undefined
  last: unknown
  waiters = new Set<Waiter>()
  // the read that waits for a hidden tab to show again (rowsFirst)
  stopWaitingToShow: (() => void) | undefined
  readonly spread: () => number
  // the address of the screen's read of this list, as the list stores key it
  readonly url: string

  constructor(answered: boolean, refused: boolean, silent: () => boolean, spread: () => number, url: string) {
    this.answered = answered
    this.refused = refused
    this.silent = silent
    this.spread = spread
    this.url = url
  }

  // One read at a time, made once the tab shows; none once the list is gone.
  readOnShow(read: () => void) {
    if (this.stopWaitingToShow) return
    this.stopWaitingToShow = focusManager.subscribe(() => {
      if (!focusManager.isFocused()) return
      this.stopShowing()
      read()
    })
  }

  stopShowing() {
    this.stopWaitingToShow?.()
    this.stopWaitingToShow = undefined
  }

  // The open turn's rows may still come: a read after its time waits for them no more.
  get waitsForRows(): boolean {
    return this.open && Date.now() - this.openedAt < FIRST_ROWS_WAIT_MS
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
    this.refused = type === 'ERROR'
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
    // a RESYNC without rows, a refusal and any other frame: the rows are not coming; a refusal is the answer, read at once
    this.answered = type !== 'ERROR'
    this.open = false
    this.parts = undefined
    this.settle(type === 'ERROR' ? 'now' : 'read')
  }

  socketClosed() {
    this.answered = false
    this.refused = false
    this.turn = 0
    this.open = false
    this.parts = undefined
    this.last = undefined
    this.settle('read')
  }

  // The open socket has carried nothing since it opened: no first frame is coming for a read waiting for one.
  socketSilent() {
    if (this.open) return
    this.settle('now')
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

// First rows answer their list as a read of it that answers does: with the event the API client sends for that read
// (services/api/client), under the address the list stores key it by, so a failure of the list ("Could not load …",
// services/listStatusStore) and the kind's refusals in the namespaces the page left (services/forbiddenStore) go as
// they would. This module loads neither store.
function rowsAnswered(url: string) {
  const detail: ListStatusDetail = { url, state: 'ok', cluster: getCurrentClusterID() }
  try {
    window.dispatchEvent(new CustomEvent(LIST_STATUS_EVENT, { detail }))
  } catch { /* non-browser */ }
}

// Taken by a list that asked for its first rows, from before its REQUEST until it stops following. answered: a frame of
// the same watch came on this socket already, so no RESYNC comes for this REQUEST. refused: that frame was an ERROR.
// silent: whether the open socket has carried no frame since it opened. spread: the wait before an open list's read, as a
// RESYNC's. path: the watch path of the list the screen reads, before a grant limited to namespaces parts it.
export function followFirstRows(
  queryKey: QueryKey,
  options: { answered: boolean; refused?: boolean; silent?: () => boolean; spread: () => number; path: string },
) {
  const hash = hashKey(queryKey)
  let follow = follows.get(hash)
  if (!follow) {
    follow = new Follow(options.answered, !!options.refused, options.silent ?? (() => false), options.spread, listUrlOfWatchPath(options.path))
    follows.set(hash, follow)
  }
  follow.holders += 1
  const mine = follow
  let stopped = false
  return {
    frame: (message: unknown) => mine.frame(message),
    socketClosed: () => mine.socketClosed(),
    socketSilent: () => mine.socketSilent(),
    stop() {
      if (stopped) return
      stopped = true
      mine.holders -= 1
      if (mine.holders > 0) return
      if (follows.get(hash) === mine) follows.delete(hash)
      mine.stopShowing()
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
// waits as that RESYNC's read would (useKubeWatchList resyncReads): the spread, then in a hidden tab until it shows again,
// the rows on screen staying the list's answer meanwhile; a first one reads at once. A list whose watch was refused, and
// one on a socket that has carried nothing since it opened (no ALIVE either), read at once, whatever asks (the clock of a
// list the limit refused, Refresh, a list opened again), until the server answers otherwise.
export function rowsFirst<T>(read: () => Promise<T>): (context: QueryFunctionContext) => Promise<T> {
  const queryFn = async (context: QueryFunctionContext): Promise<T> => {
    const hash = hashKey(context.queryKey)
    if (!follows.has(hash)) {
      if (!firstRowsOn(context.client)) return read()
      await nextTask()
    }
    const follow = follows.get(hash)
    if (!follow || follow.refused || follow.silent() || (follow.answered && !follow.waitsForRows)) return read()
    const { signal } = context
    const outcome = await follow.wait(signal)
    if (Array.isArray(outcome)) {
      // rows answered: a read an earlier turn left waiting for the tab to show is not needed
      follow.stopShowing()
      rowsAnswered(follow.url)
      return outcome as T
    }
    if (outcome === 'gone') await nextTask()
    else if (outcome === 'read' && context.client.getQueryCache().get(hash)?.state.data !== undefined) {
      await sleep(follow.spread())
      const shown = context.client.getQueryCache().get(hash)?.state.data as T | undefined
      if (shown !== undefined && !signal.aborted && !focusManager.isFocused()) {
        follow.readOnShow(() => void context.client.invalidateQueries({ queryKey: context.queryKey }))
        return shown
      }
    }
    if (signal.aborted) throw new Error('the list stopped waiting for its rows')
    follow.stopShowing()
    return read()
  }
  return Object.assign(queryFn, { [READS_FIRST_ROWS]: true })
}
