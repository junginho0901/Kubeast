// What a Dock log window holds while its view is not drawn: how the view was set, its lines, and where to read from when
// it is drawn again. In memory only, one for each window, gone with it.

import { LOG_KEPT, LineDedup, emptyStore, type LevelChoice, type RowStore } from './logRows'
import type { LogMode } from './useLogView'

/** How a log view is set. */
export interface LogSettings {
  mode: LogMode
  previous: boolean
  lines: number
  since: number
  level: LevelChoice
  find: string
  stamps: boolean
  wrap: boolean
  json: boolean
  /** The pods of a workload the person chose; none = the server's choice. */
  chosen: string[]
  again: number
}

export interface LogKeep {
  view: LogSettings
  /** What the lines were read with: another read starts them over. */
  key: string
  store: RowStore
  dedup: LineDedup
  /** How many pods the last connection followed. */
  pods: number
  /** A one-time read has answered: its lines are shown again without another. */
  read: boolean
  /** Times by the browser's clock only: the connection opened, its last line came, it was closed. */
  openedAt: number | null
  lastLineAt: number | null
  closedAt: number | null
  /** The `again` of the last connection that sent a line: another one is Follow again, not a window drawn again. */
  again: number
  /** The pods chosen at the last read, and the `again` then. */
  podsKey: string
  podsAgain: number
}

export const newKeep = (view: LogSettings): LogKeep => ({ view, key: '', store: emptyStore(), dedup: new LineDedup(), pods: 0, read: false, openedAt: null, lastLineAt: null, closedAt: null, again: view.again, podsKey: '', podsAgain: view.again })

export function startOver(keep: LogKeep, key: string): void {
  Object.assign(keep, newKeep(keep.view), { key })
}

/** A connection closed this soon after it opened may still have been sending the earlier lines. */
const SETTLED_MS = 5000
/** Read this much further back than the last line: the server's clock and the node's differ. */
const MARGIN_SECONDS = 30
/** The server's limit of since_seconds. */
const MAX_SINCE_SECONDS = 604800

/** The times of the last connection that is known to have sent what was missed. */
export const timesOf = ({ openedAt, lastLineAt, closedAt }: LogKeep) => ({ openedAt, lastLineAt, closedAt })

/** A connection closed so soon after it opened that it may not have sent the earlier lines yet. */
export const unsettled = ({ openedAt, closedAt }: Pick<LogKeep, 'openedAt' | 'closedAt'>): boolean =>
  openedAt !== null && closedAt !== null && closedAt - openedAt < SETTLED_MS

/** since_seconds to follow again from the lines kept, or null to read from the start. */
export function resumeSeconds(keep: Pick<LogKeep, 'openedAt' | 'lastLineAt' | 'closedAt'>, now: number): number | null {
  const { lastLineAt } = keep
  if (lastLineAt === null || now < lastLineAt) return null
  if (unsettled(keep)) return null
  const seconds = Math.ceil((now - lastLineAt) / 1000) + MARGIN_SECONDS
  return seconds > MAX_SINCE_SECONDS ? null : seconds
}

/** tail_lines of that read. A merged log applies it to each pod, so its pods share what the view can keep. */
export const resumeTail = (merged: boolean, chosen: number, pods: number): number =>
  merged ? Math.max(chosen, Math.ceil(LOG_KEPT / Math.max(1, pods))) : LOG_KEPT
