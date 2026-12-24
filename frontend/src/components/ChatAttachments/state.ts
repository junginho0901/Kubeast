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
  // from a pick, paste or drop until its files are in items: the question is not sent meanwhile
  reading: boolean
  // the names of the files being read, one chip each; hold lists some and returns what takes them off again
  readingFiles?: { id: number; name: string }[]
  hold?: (names: string[]) => () => void
  // the same as a handler reads it, before the next draw
  busy: () => boolean
  // runs the reads one after another, so each counts against the files the one before added
  queue: (task: () => Promise<void>) => Promise<void>
  // which question the files are for; clear (the question sent) starts the next one
  question: () => number
}

// Send needs text, nothing holding the input (an answer streaming, a conversation being made) and no file being read.
export function maySend(text: string, held: boolean, reading: boolean): boolean {
  return text.trim().length > 0 && !held && !reading
}

// The reads of one chat input's files, one after another; onCount hears how many are waiting or running.
export function serialReads(onCount: (count: number) => void) {
  let tail: Promise<void> = Promise.resolve()
  let count = 0
  const queue = (task: () => Promise<void>) => {
    onCount(++count)
    const run = tail.then(task)
    tail = run.catch(() => undefined)
    return run.finally(() => onCount(--count))
  }
  return { queue, busy: () => count > 0 }
}

export function useAttachmentState(): AttachmentState {
  const [items, setItemsState] = useState<PendingAttachment[]>([])
  const [refusals, setRefusals] = useState<Refusal[]>([])
  const [reading, setReading] = useState(false)
  const [reads] = useState(() => serialReads((count) => setReading(count > 0)))
  const ref = useRef<PendingAttachment[]>([])
  const asked = useRef(0)
  const [readingFiles, setReadingFiles] = useState<{ id: number; name: string }[]>([])
  const held = useRef(0)
  const hold = useCallback((names: string[]) => {
    const mine = names.map((name) => ({ id: ++held.current, name }))
    setReadingFiles((now) => [...now, ...mine])
    return () => setReadingFiles((now) => now.filter((f) => !mine.includes(f)))
  }, [])
  const setItems = useCallback((next: PendingAttachment[]) => {
    ref.current = next
    setItemsState(next)
  }, [])
  const latest = useCallback(() => ref.current, [])
  const clear = useCallback(() => {
    ref.current = []
    asked.current += 1
    setItemsState([])
    setRefusals([])
  }, [])
  const question = useCallback(() => asked.current, [])
  return { items, setItems, refusals, setRefusals, latest, clear, reading, readingFiles, hold, busy: reads.busy, queue: reads.queue, question }
}

export const LazyAttachButton = lazy(() => import('./AttachmentControls').then((m) => ({ default: m.AttachButton })))
export const LazyAttachmentTray = lazy(() => import('./AttachmentControls').then((m) => ({ default: m.AttachmentTray })))
