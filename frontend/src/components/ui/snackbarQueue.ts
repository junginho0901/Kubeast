export interface SnackbarMessage {
  message: string
  tone?: 'neutral' | 'positive' | 'critical'
  action?: { label: string; onClick: () => void }
  testId?: string
  /** a newer message of the same key takes this one's place */
  key?: string
  /** the screen says these words itself */
  silent?: boolean
}

export type Queued = SnackbarMessage & { id: number }

export const SNACKBAR_MS = 4000

/** How long a message stays: a failure until it is closed. */
export function snackbarLife(tone: SnackbarMessage['tone']): number | null {
  return tone === 'critical' ? null : SNACKBAR_MS
}

/** One is shown at a time, in the order they came, a new failure first (second while the shown one is held); a key replaces its older message, and without one the same words waiting are not added twice. */
export function enqueue(queue: Queued[], next: Queued, held = false, leaving: number | null = null): Queued[] {
  // a bar on its way out takes nothing in: what merged into it would go with it
  if (queue[0] && queue[0].id === leaving) return [queue[0], ...enqueue(queue.slice(1), next)]
  const at = next.key === undefined ? -1 : queue.findIndex((q) => q.key === next.key)
  let rest = at < 0 ? queue : queue.filter((q) => q.key !== next.key)
  if (next.key === undefined) {
    const same = rest.find((q) => q.key === undefined && q.message === next.message && q.tone === next.tone)
    // a failure shown and held is left as it is: the same words again are only said again
    if (same && (next.tone !== 'critical' || (held && same === queue[0]))) return queue
    if (same) rest = rest.filter((q) => q !== same)
  }
  // the bar under the pointer or the focus stays: its buttons must not turn into another message's
  if (held && at === 0) return [next, ...rest]
  if (next.tone === 'critical') return held && rest.length ? [rest[0], next, ...rest.slice(1)] : [next, ...rest]
  return at < 0 ? [...rest, next] : [...rest.slice(0, at), next, ...rest.slice(at)]
}

export function dequeue(queue: Queued[], id: number): Queued[] {
  return queue.filter((q) => q.id !== id)
}
