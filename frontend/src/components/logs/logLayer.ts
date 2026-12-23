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
