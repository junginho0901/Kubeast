// A live tail of the pod a line came from: the console's followed log (one EventSource of the pod's own log stream, the
// same route and the same caps as the Pod drawer's Logs tab), started when the person presses "follow" and ended when
// they press it again, close the panel or leave. Nothing opens by itself, nothing reopens by itself past what
// EventSource does, and the lines kept are the last TAIL_KEPT.

import type { LogSearchLine } from '@/services/api/types'

export const TAIL_KEPT = 500
export const TAIL_START_LINES = 50

/** Whether the line says which pod and container to follow. */
export const canTail = (l: LogSearchLine): boolean => !!l.namespace && !!l.pod

/** The followed log's address for a line's pod and container (the cluster named so the stream reads that cluster). */
export function tailUrl(l: LogSearchLine, clusterId: string | undefined, since: number | null = null): string | null {
  if (!canTail(l)) return null
  return `/api/v1/cluster/namespaces/${encodeURIComponent(l.namespace)}/pods/${encodeURIComponent(l.pod)}/logs/stream` +
    `?${l.container ? `container=${encodeURIComponent(l.container)}&` : ''}tail_lines=${since ? TAIL_KEPT : TAIL_START_LINES}` +
    (since ? `&since_seconds=${since}` : '') +
    (clusterId ? `&cluster=${encodeURIComponent(clusterId)}` : '')
}

// when the box follows its newest line (atEnd, pausesFollow, resumesFollow) is shared with the console's log view
export { atEnd, pausesFollow, resumesFollow, type TailInput } from '@/utils/logLines/tail'

/** The shown lines and the lines held back while the follow is stopped, with one more line (held back when `paused`). */
export interface TailState { lines: string[]; pending: string[]; dropped: number }

/** Held-back lines past `kept` drop the oldest; `dropped` counts them. */
export function pushTail(s: TailState, next: string, paused: boolean, kept: number = TAIL_KEPT): TailState {
  if (!paused) return { ...s, lines: appendTail(s.lines, next, kept) }
  return { lines: s.lines, pending: appendTail(s.pending, next, kept), dropped: s.dropped + (s.pending.length >= kept ? 1 : 0) }
}

/** The shown lines with the held-back ones after them, the oldest dropped past `kept`. */
export const mergeTail = (lines: string[], pending: string[], kept: number = TAIL_KEPT): string[] => lines.concat(pending).slice(-kept)

/** The kept lines with one more (the oldest dropped past `kept`). */
export function appendTail(lines: string[], next: string, kept: number = TAIL_KEPT): string[] {
  const out = lines.length >= kept ? lines.slice(lines.length - kept + 1) : lines.slice()
  out.push(next)
  return out
}

/** The one pod and container every line came from, as the first of them; undefined where they differ or say none. */
export function onlyPodLine(lines: LogSearchLine[]): LogSearchLine | undefined {
  const first = lines[0]
  if (!first || !canTail(first)) return undefined
  return lines.every((l) => l.namespace === first.namespace && l.pod === first.pod && l.container === first.container) ? first : undefined
}
