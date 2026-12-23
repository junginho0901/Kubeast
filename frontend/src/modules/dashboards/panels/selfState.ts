import { useEffect } from 'react'

import { everyUntilRefused } from '@/services/queryDefaults'

import { retryAfterSeconds, statusOf } from '../panelState'
import { errorText } from '../variableState'
import type { SelfShown } from './listKinds'

const REASON_CHARS = 200

/** What a self-reading panel tells the frame of its read: a failure by its status (refused, past the limit, failed), else how many rows. */
export function readState(read: { active: boolean; loading: boolean; error: unknown; items: number | undefined }): SelfShown {
  if (read.error) {
    const status = statusOf(read.error)
    const reason = errorText(read.error).slice(0, REASON_CHARS)
    if (status === 429) {
      const wait = retryAfterSeconds(read.error)
      return { state: 'limited', reason, ...(wait === null ? {} : { retry_after_s: wait }) }
    }
    return { state: status === 403 ? 'refused' : 'failed', reason }
  }
  if (read.items === undefined) return { state: read.active ? 'loading' : 'not_read' }
  return read.items === 0 ? { state: 'no_data', items: 0 } : { state: 'shown', items: read.items }
}

/** Tells the frame the panel's state once per change (as JSON, so an equal state of a new render tells nothing again). */
export function useTell(onSelf: ((shown: SelfShown) => void) | undefined, shown: SelfShown): void {
  const key = JSON.stringify(shown)
  useEffect(() => {
    onSelf?.(JSON.parse(key) as SelfShown)
  }, [onSelf, key])
}

/** A list panel's own refresh: every `ms` while the dashboard's refresh runs, none while it is off or paused (`live` false); a refused read stops it either way. */
export const listEvery = (ms: number, live: boolean | undefined) => (live === false ? false as const : everyUntilRefused(ms))
