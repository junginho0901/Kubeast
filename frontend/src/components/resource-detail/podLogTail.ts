import type { LogViewLayer, PodLogRead } from '@/components/logs/logLayer'

export type { LogViewLayer, PodLogRead }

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
