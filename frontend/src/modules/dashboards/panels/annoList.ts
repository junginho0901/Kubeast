// The annotations list's rows: the cluster's events and, with showRollouts, its rollouts, newest first. The console has
// no annotation store of its own yet, so the list is what the cluster's timeline says happened.

import type { TimelineResult } from '@/services/api/types'
import type { HandAnnotation } from '../handAnnotations'
import type { AnnoListOptions } from './listKinds'

export interface AnnoRow {
  key: string
  atMs: number
  kind: 'event' | 'rollout' | 'note'
  // Warning or Normal for an event
  tone: 'warning' | 'normal'
  title: string
  about: string
  message: string
  // a note's panel, where it was made for one
  panel?: string
}

const ms = (s: string | undefined): number => {
  const t = s ? Date.parse(s) : NaN
  return Number.isFinite(t) ? t : 0
}

/** The rows of a timeline answer, newest first, at most opts.limit; with onlyInTimeRange only those inside [fromMs, toMs]. */
export function annoRows(answer: TimelineResult | undefined, opts: AnnoListOptions, fromMs: number, toMs: number): AnnoRow[] {
  const rows: AnnoRow[] = []
  for (const [i, e] of (answer?.events ?? []).entries()) {
    const about = e.involved_object ?? e.resource
    rows.push({ key: `e${i}`, atMs: ms(e.last_seen || e.timestamp), kind: 'event', tone: e.type === 'Warning' ? 'warning' : 'normal', title: e.reason, about: [about?.kind, about?.name].filter(Boolean).join('/') + (about?.namespace ? ` (${about.namespace})` : ''), message: e.message })
  }
  if (opts.showRollouts && !opts.type) {
    for (const [i, r] of (answer?.rollout_history ?? []).entries()) {
      rows.push({ key: `r${i}`, atMs: ms(r.created_at), kind: 'rollout', tone: 'normal', title: `#${r.revision}`, about: `${r.kind}/${r.name} (${r.namespace})`, message: r.images.join(', ') })
    }
  }
  const inRange = opts.onlyInTimeRange ? rows.filter((r) => r.atMs >= fromMs && r.atMs <= toMs) : rows
  return inRange.sort((a, b) => b.atMs - a.atMs).slice(0, opts.limit)
}

/** The notes as rows of the list: every tag asked for, inside the range with onlyInTimeRange; about says what the options show of a note. */
export function noteRows(notes: readonly HandAnnotation[], opts: AnnoListOptions, show: { tags: string[]; showTags: boolean; showUser: boolean }, fromMs: number, toMs: number, by: (author: string) => string): AnnoRow[] {
  return notes.flatMap((n) => {
    const atMs = ms(n.time)
    if (!show.tags.every((t) => n.tags.includes(t)) || (opts.onlyInTimeRange && (atMs > toMs || ms(n.time_end ?? n.time) < fromMs))) return []
    const about = [show.showTags ? n.tags.join(', ') : '', show.showUser ? by(n.author_user_id) : ''].filter(Boolean).join(' · ')
    return [{ key: `n${n.id}`, atMs, kind: 'note' as const, tone: 'normal' as const, title: n.text, about, message: n.text, ...(n.panel ? { panel: n.panel } : {}) }]
  })
}

/** The events' rows and the notes' rows in one list, newest first, at most `limit`. */
export const withNotes = (rows: AnnoRow[], notes: AnnoRow[], limit: number): AnnoRow[] => [...rows, ...notes].sort((a, b) => b.atMs - a.atMs).slice(0, limit)
