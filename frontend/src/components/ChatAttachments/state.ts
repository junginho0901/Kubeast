// What a chat input holds of its question's files, and the lazily loaded controls that add and show them: the reading,
// shrinking and drawing (AttachmentControls) come only with chart ai.attachments on, as their own chunk.

import { lazy, useCallback, useRef, useState } from 'react'
import type { PendingAttachment } from '@/services/chatAttachments'
import type { Refusal } from './readFiles'

export interface AttachmentState {
  items: PendingAttachment[]
  setItems: (next: PendingAttachment[]) => void
  // the files of the last pick, paste or drop that were not taken, with why
  refusals: Refusal[]
  setRefusals: (next: Refusal[]) => void
  // the items as last set, for a read that comes after an await
  latest: () => PendingAttachment[]
  clear: () => void
}

export function useAttachmentState(): AttachmentState {
  const [items, setItemsState] = useState<PendingAttachment[]>([])
  const [refusals, setRefusals] = useState<Refusal[]>([])
  const ref = useRef<PendingAttachment[]>([])
  const setItems = useCallback((next: PendingAttachment[]) => {
    ref.current = next
    setItemsState(next)
  }, [])
  const latest = useCallback(() => ref.current, [])
  const clear = useCallback(() => {
    ref.current = []
    setItemsState([])
    setRefusals([])
  }, [])
  return { items, setItems, refusals, setRefusals, latest, clear }
}

export const LazyAttachButton = lazy(() => import('./AttachmentControls').then((m) => ({ default: m.AttachButton })))
export const LazyAttachmentTray = lazy(() => import('./AttachmentControls').then((m) => ({ default: m.AttachmentTray })))
