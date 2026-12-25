/** What the log view shows, told to the chat as the `log` field of the layer: the view's state and how many lines it keeps. */
export interface LogViewLayer {
  mode: 'follow' | 'once'
  paused: boolean
  container: string
  previous: boolean
  /** seconds, 0 = all of the log */
  since: number
  level: 'all' | 'warn' | 'error'
  find: string
  lines_kept: number
  lines_dropped: number
  /** the pods of a workload's merged log */
  pods?: string[]
}

/** What a log view has to tell the screen it is on: whether lines are shown, their tail as text, and how the view is set. */
export interface PodLogRead {
  shown: boolean
  data: unknown
  view?: LogViewLayer
}

/**
 * The chat layer's log fields: `log_tail` is the last 1500 characters of the lines the view shows, once they are shown and
 * nothing before; `log` says how the view is set, only while lines are shown.
 */
export function podLogTail(read: PodLogRead): { log_tail?: string; log?: LogViewLayer } {
  const data = read.data
  const tail = typeof data === 'string' && data.length > 1500 ? data.slice(-1500) : data
  if (!read.shown || !tail) return {}
  return { log_tail: tail as string, ...(read.view ? { log: read.view } : {}) }
}
