import { useRef } from 'react'
import { createdSecondsOf } from './podRemoval'

/**
 * The creation time (unix seconds) of the pod a window was opened on, kept while it is open. A pod of the same name made
 * after that (a StatefulSet's comes back under its name) is another pod: the server refuses a removal naming the first.
 * Undefined while the object has not been read: the removal then names no pod.
 */
export function useSeenCreated(open: boolean, key: string, createdAt: unknown): number | undefined {
  const seen = useRef<{ key: string; at: number | undefined }>({ key: '', at: undefined })
  if (!open) {
    seen.current = { key: '', at: undefined }
  } else if (seen.current.key !== key) {
    seen.current = { key, at: createdSecondsOf(createdAt) }
  } else if (seen.current.at === undefined) {
    seen.current.at = createdSecondsOf(createdAt)
  }
  return seen.current.at
}
