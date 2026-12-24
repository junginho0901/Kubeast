import { createContext, useContext, useEffect, useId } from 'react'

import { failureFields } from '@/utils/aiContext/readFailure'

// The small notices a dashboard's parts show (the notes bar, links, alert lane, "why is it empty", the cardinality list)
// when a read of theirs failed. They are told to the floating chat inside the screen's one layer, as `notices`, not as
// layers of their own (a screen's second base layer is not sent). A part outside a screen that collects them tells nothing.

export interface NoticeStore {
  /** `owner` is the part that tells it: two parts with one key each keep their own notice (the second is named `key (2)`), and one going takes back only its own */
  set(key: string, value: Record<string, unknown> | null, owner?: string): void
  snapshot(): Record<string, Record<string, unknown>>
  subscribe(fn: () => void): () => void
}

export function createNoticeStore(): NoticeStore {
  const held = new Map<string, { key: string; value: Record<string, unknown> }>()
  let current: Record<string, Record<string, unknown>> = {}
  const listeners = new Set<() => void>()
  const read = (): Record<string, Record<string, unknown>> => {
    const out: Record<string, Record<string, unknown>> = {}
    const seen = new Map<string, number>()
    for (const { key, value } of held.values()) {
      const n = (seen.get(key) ?? 0) + 1
      seen.set(key, n)
      out[n === 1 ? key : `${key} (${n})`] = value
    }
    return out
  }
  return {
    set(key, value, owner = '') {
      const id = `${key}\u0000${owner}`
      if (value === null ? !held.has(id) : JSON.stringify(held.get(id)?.value) === JSON.stringify(value)) return
      if (value === null) held.delete(id)
      else held.set(id, { key, value })
      current = read()
      listeners.forEach((fn) => fn())
    },
    snapshot: () => current,
    subscribe(fn) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  }
}

export const NoticeContext = createContext<NoticeStore | null>(null)

/** Tells the screen's layer this notice while `value` is set (a failed read), and takes it back when it is null or the part goes. */
export function useScreenNotice(key: string, value: Record<string, unknown> | null): void {
  const store = useContext(NoticeContext)
  const json = value === null ? '' : JSON.stringify(value)
  const owner = useId()
  useEffect(() => {
    store?.set(key, json ? (JSON.parse(json) as Record<string, unknown>) : null, owner)
    return () => store?.set(key, null, owner)
  }, [store, key, json, owner])
}

/** A failed read as a notice: `refused: reason`, or `failed: { status, reason }`. */
export const failedNotice = (err: unknown): Record<string, unknown> => failureFields('', err)
