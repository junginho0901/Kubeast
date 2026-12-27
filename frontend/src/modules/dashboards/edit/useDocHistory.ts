import { useCallback, useState } from 'react'

import { canRedo, canUndo, commit, redo, startHistory, undo, type ChangeBy, type History } from './docHistory'

type Update<T> = T | ((current: T) => T)

export interface DocHistory<T> {
  doc: T
  // a change; a value of null on either side (the view's "not editing") starts the line again instead of joining it
  apply: (update: Update<T>, by?: ChangeBy, run?: string) => void
  undo: () => T
  redo: () => T
  canUndo: boolean
  canRedo: boolean
  // who made the change Undo would take back, for the button's words
  lastBy: ChangeBy
}

/** A document with an undo line: person's edits and the AI help's go on one stack (docHistory.ts). */
export function useDocHistory<T>(initial: () => T, onCommit?: (from: T, to: T) => void): DocHistory<T> {
  const [h, setH] = useState<History<T>>(() => startHistory(initial()))
  const apply = useCallback((update: Update<T>, by: ChangeBy = 'person', run?: string) => {
    setH((cur) => {
      const next = typeof update === 'function' ? (update as (c: T) => T)(cur.present) : update
      if (Object.is(next, cur.present)) return cur
      if (next === null || cur.present === null) return startHistory(next)
      onCommit?.(cur.present, next)
      return commit(cur, next, by, run)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's note of a commit, the same for its life
  }, [])
  // the document an Undo or Redo gives is computed from this render's line, so the caller can sync what it keeps beside
  const stepUndo = () => {
    const n = undo(h)
    setH(n)
    return n.present
  }
  const stepRedo = () => {
    const n = redo(h)
    setH(n)
    return n.present
  }
  return { doc: h.present, apply, undo: stepUndo, redo: stepRedo, canUndo: canUndo(h), canRedo: canRedo(h), lastBy: h.lastBy }
}
