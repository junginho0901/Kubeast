// The lines a log view holds: at most the last LOG_KEPT, the ones that come while the person has scrolled up held apart,
// the repeats a reconnection reads again dropped. Pure functions over plain values, so each rule has its test.

import { logLevel, findLines, type LogLevel } from '@/utils/logLines/logLines'
import { stripAnsi } from '@/utils/logLines/ansi'

/** The most lines a view keeps, and the most it holds apart while paused. */
export const LOG_KEPT = 5000
/** A line longer than this shows its start, with a way to show the whole of it. */
export const LINE_SHOWN_CHARS = 8000
/** Lines are put on the screen once in this many milliseconds. */
export const LOG_BATCH_MS = 250

export interface LogRow {
  /** Counts up for the life of the view, so a row keeps its key as older ones leave. */
  key: number
  /** Which pod, as the server numbered it on its connection; -1 for a note of the view itself. */
  pod: number
  /** The pod's name, kept with the line: the numbers change when the connection is made again. */
  name: string
  /** The kubelet's time as written, `-` when the line came without one. */
  stamp: string
  text: string
}

export interface RowStore {
  rows: LogRow[]
  /** Lines that came while the view was paused, shown once it goes on. */
  pending: LogRow[]
  /** How many lines left the view because it keeps only the last LOG_KEPT. */
  dropped: number
  nextKey: number
}

export const emptyStore = (): RowStore => ({ rows: [], pending: [], dropped: 0, nextKey: 1 })

function keepLast(rows: LogRow[], kept: number): { rows: LogRow[]; cut: number } {
  const cut = Math.max(0, rows.length - kept)
  return { rows: cut > 0 ? rows.slice(cut) : rows, cut }
}

/** One batch of lines more: shown, or held apart while `paused`. Past `kept` the oldest go and are counted. */
export function addRows(s: RowStore, add: Omit<LogRow, 'key'>[], paused = false, kept: number = LOG_KEPT): RowStore {
  if (add.length === 0) return s
  const made = add.map((r, i) => ({ ...r, key: s.nextKey + i }))
  const nextKey = s.nextKey + add.length
  if (paused) {
    const k = keepLast(s.pending.concat(made), kept)
    return { ...s, pending: k.rows, dropped: s.dropped + k.cut, nextKey }
  }
  const k = keepLast(s.rows.concat(made), kept)
  return { ...s, rows: k.rows, dropped: s.dropped + k.cut, nextKey }
}

/** The held lines join the shown ones (the view goes on). */
export function resumeRows(s: RowStore, kept: number = LOG_KEPT): RowStore {
  if (s.pending.length === 0) return s
  const k = keepLast(s.rows.concat(s.pending), kept)
  return { ...s, rows: k.rows, pending: [], dropped: s.dropped + k.cut }
}

export const clearRows = (s: RowStore): RowStore => ({ rows: [], pending: [], dropped: 0, nextKey: s.nextKey })

/** The kubelet's stamp with its fraction padded to nine digits, so two stamps compare as text. */
export function normStamp(stamp: string): string {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(stamp)
  return m ? `${m[1]}.${(m[2] ?? '').padEnd(9, '0')}${m[3]}` : stamp
}

const RECENT_PER_POD = 2000

const zoneOf = (stamp: string): string => /(Z|[+-]\d\d:\d\d)$/.exec(stamp)?.[1] ?? ''

/**
 * Drops the lines a reconnection reads again. After a connection comes back the server reads a few seconds before the last
 * line it sent, so each pod's lines are told apart by their stamp and text: while a pod replays, a line it already showed
 * (as often as it showed it) is dropped, and the first line past its newest stamp ends the replay. A line with no stamp is
 * always kept. A pod that was 5 seconds behind when the connection broke can lose lines, which the screen does not hide:
 * it says the connection was cut where it was.
 */
export class LineDedup {
  private recent = new Map<string, Map<string, number>>()
  private newest = new Map<string, string>()
  private replay = new Map<string, Map<string, number>>()
  // the latest stamp of a line no longer remembered: a replay reaching back past what is kept drops up to it
  private forgotten = new Map<string, string>()
  // set while a pod replays a read made by time: the stamp of the first line remembered when it began
  private floors = new Map<string, string>()

  /** The connection came back: every pod that sent lines replays until it sends one it has not shown. */
  reconnected(): void {
    for (const pod of this.newest.keys()) this.replay.set(pod, new Map())
  }

  /**
   * The log is read again by time after a pause, which may reach back over far more lines than are remembered: what is
   * older than the first of them was shown already, and a line never seen at or after it is kept.
   */
  resumed(): void {
    for (const pod of this.newest.keys()) {
      this.replay.set(pod, new Map())
      const first = this.recent.get(pod)?.keys().next().value
      if (first !== undefined) this.floors.set(pod, first.slice(0, first.indexOf(' ')))
    }
  }

  private forget(pod: string): void {
    for (const map of [this.recent, this.newest, this.replay, this.forgotten, this.floors]) map.delete(pod)
  }

  accept(pod: string, stamp: string, text: string): boolean {
    if (stamp === '-') return true
    const norm = normStamp(stamp)
    const key = `${norm} ${text}`
    let seen = this.recent.get(pod)
    const replaying = this.replay.get(pod)
    if (!replaying && norm < (this.forgotten.get(pod) ?? '')) {
      // Older than a line already forgotten, outside a replay: a new pod of the same name whose node's clock is behind.
      // What is remembered of the old one would drop its lines at the next reconnection.
      this.recent.delete(pod)
      this.newest.delete(pod)
      this.forgotten.delete(pod)
      seen = undefined
    }
    if (replaying) {
      const floor = this.floors.get(pod)
      // another time zone than the lines held (a pod of the same name on another node): the texts cannot be compared
      if (floor !== undefined && zoneOf(norm) !== zoneOf(floor)) {
        this.forget(pod)
        return this.accept(pod, stamp, text)
      }
      if (floor !== undefined ? norm < floor : norm <= (this.forgotten.get(pod) ?? '')) return false
      const before = seen?.get(key) ?? 0
      const again = replaying.get(key) ?? 0
      if (again < before) {
        replaying.set(key, again + 1)
        return false
      }
      // A line taken during the replay counts as read again too, or the next one alike would pass for it.
      replaying.set(key, again + 1)
      if (norm > (this.newest.get(pod) ?? '')) {
        this.replay.delete(pod)
        this.floors.delete(pod)
      }
    }
    let mine = seen
    if (!mine) {
      mine = new Map()
      this.recent.set(pod, mine)
    }
    mine.set(key, (mine.get(key) ?? 0) + 1)
    if (mine.size > RECENT_PER_POD) {
      const oldest = mine.keys().next().value as string
      mine.delete(oldest)
      const at = oldest.slice(0, oldest.indexOf(' '))
      if (at > (this.forgotten.get(pod) ?? '')) this.forgotten.set(pod, at)
    }
    if (norm > (this.newest.get(pod) ?? '')) this.newest.set(pod, norm)
    return true
  }
}

export type LevelChoice = 'all' | 'warn' | 'error'

const levels = new WeakMap<LogRow, LogLevel>()
const levelOf = (r: LogRow): LogLevel => {
  let l = levels.get(r)
  if (!l) {
    l = logLevel(r.text)
    levels.set(r, l)
  }
  return l
}

/** The rows the level choice lets through: Warnings keeps warnings and errors, Errors keeps errors. */
export function byLevel(rows: LogRow[], choice: LevelChoice): LogRow[] {
  if (choice === 'all') return rows
  // a note of the view itself (pod -1: the connection was cut) is never filtered out
  return rows.filter((r) => r.pod < 0 || (choice === 'error' ? levelOf(r) === 'error' : levelOf(r) !== 'other'))
}

/** The places in `rows` whose text holds `query` (any case, colour codes not counted). */
export const matchesIn = (rows: LogRow[], query: string): number[] => findLines(rows.map((r) => ({ line: r.text })), query)

/** What a view tells the person when a filter leaves no line. */
export function noMatchText(held: number, shown: number): { hidden: number } | null {
  return shown === 0 && held > 0 ? { hidden: held } : null
}

/** The text a row shows: with its stamp when the view shows times, colour codes taken off. */
export function rowText(r: LogRow, timestamps: boolean): string {
  const text = stripAnsi(r.text)
  return timestamps && r.stamp !== '-' ? `${r.stamp} ${text}` : text
}

/** The start of a line past LINE_SHOWN_CHARS, or the line itself. */
export const shownPart = (text: string, whole: boolean): string => (whole || text.length <= LINE_SHOWN_CHARS ? text : text.slice(0, LINE_SHOWN_CHARS))

/** The chat layer's `log_tail`: the last 1500 characters of the lines shown, in the order shown. */
export function shownTail(rows: LogRow[], timestamps: boolean, tagOf?: (r: LogRow) => string | null): string {
  let out = ''
  for (let i = rows.length - 1; i >= 0 && out.length < 1500; i--) {
    // a note of the view itself (pod -1) is not the log: the chat is told the log's own lines
    if (rows[i].pod < 0) continue
    const tag = tagOf?.(rows[i])
    out = (tag ? `${tag} ` : '') + rowText(rows[i], timestamps) + (out ? '\n' : '') + out
  }
  return out.length > 1500 ? out.slice(-1500) : out
}

/** The period choices, in seconds (0 = all of the log). */
export const SINCE_CHOICES = [0, 300, 900, 3600, 21600, 86400] as const
export const LINE_CHOICES = [100, 500, 1000, 5000] as const
