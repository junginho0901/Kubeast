// Why the live updates of what is on screen stopped, read from the watch socket's ERROR frames: the rows stay as they
// were, so the page has to say they may be old. A kind the cluster does not serve and a kind with no live updates are
// not here: the first page says so itself and the second never had any to lose.

import { useSyncExternalStore } from 'react'
import { listSegmentOfWatchPath } from '@/utils/forbiddenResource'

export type WatchProblem = 'forbidden' | 'limit' | 'server_limit' | 'server_memory' | 'unreachable' | 'failed' | 'scope' | 'server_opening' | 'disconnected'

type WatchFrame = { type: string; error?: { message?: string; reason?: string; limit_scope?: string } }

// A list waiting for its turn to open starts by itself in a moment, so any other problem says more.
const SERIOUS_FIRST: WatchProblem[] = ['forbidden', 'limit', 'server_limit', 'server_memory', 'unreachable', 'failed', 'scope', 'server_opening']
const SILENT = new Set(['not_served', 'unsupported'])

// A scope this screen does not know, from a newer server, reads as the tab's limit, as one with no scope does.
const LIMIT_OF_SCOPE: Record<string, WatchProblem> = { server: 'server_limit', memory: 'server_memory', opening: 'server_opening' }
const limitOf = (frame: WatchFrame): WatchProblem => LIMIT_OF_SCOPE[frame.error?.limit_scope ?? ''] ?? 'limit'

// The list a watch feeds, as forbiddenStore's segments name it.
function listOfWatch(key: string): string {
  return listSegmentOfWatchPath(key.slice(key.indexOf('\n') + 1))
}

const problems = new Map<string, WatchProblem>()
const listeners = new Set<() => void>()
let version = 0
// the socket itself has carried nothing for long (watchMultiplexer): no frame can say it, and a change of cluster does not end it
let socketDown = false

const notify = () => {
  version += 1
  for (const l of listeners) l()
}

const set = (key: string, problem: WatchProblem) => {
  if (problems.get(key) === problem) return
  problems.set(key, problem)
  notify()
}

export function clearWatchProblem(key: string): void {
  if (problems.delete(key)) notify()
}

export function resetWatchProblems(): void {
  if (problems.size === 0) return
  problems.clear()
  notify()
}

export function setSocketDown(down: boolean): void {
  if (socketDown === down) return
  socketDown = down
  notify()
}

// One frame of a watch: an ERROR sets its problem, anything else means it answers again.
export function recordWatchFrame(key: string, frame: WatchFrame): void {
  if (frame.type !== 'ERROR') {
    clearWatchProblem(key)
    return
  }
  const reason = frame.error?.reason ?? ''
  if (SILENT.has(reason)) return
  if (reason === 'limit') {
    set(key, limitOf(frame))
    return
  }
  set(key, SERIOUS_FIRST.includes(reason as WatchProblem) ? (reason as WatchProblem) : 'failed')
}

// The most serious problem, past the lists the page already says it was refused: those have no rows to go old.
export function getWatchProblem(refusedLists?: ReadonlySet<string>): WatchProblem | undefined {
  if (socketDown) return 'disconnected'
  const present = new Set<WatchProblem>()
  for (const [key, problem] of problems) {
    if (!refusedLists?.has(listOfWatch(key))) present.add(problem)
  }
  return SERIOUS_FIRST.find((p) => present.has(p))
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
const getVersion = () => version

export function useWatchProblem(refusedLists?: ReadonlySet<string>): WatchProblem | undefined {
  useSyncExternalStore(subscribe, getVersion, getVersion)
  return getWatchProblem(refusedLists)
}
