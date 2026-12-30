// The editor's undo line: the document as it was before each change, in one stack for what a person did and what the
// AI help applied, so Undo takes back the newest of either. Pure functions over a value; the editor keeps one in state.
// The same module keeps the draft of an edit in the tab's sessionStorage, so a reload or a crash does not lose it.

import type { EditAccess } from '../access'
import type { TeamRef, Visibility } from '../model'

export type ChangeBy = 'person' | 'ai'

export interface Entry<T> {
  doc: T
  by: ChangeBy
}

export interface History<T> {
  present: T
  // what the document was before each change, oldest first, and what Undo took back, the next Redo first
  past: Entry<T>[]
  future: Entry<T>[]
  // who made the change now on screen (the one Undo would take back)
  lastBy: ChangeBy
  // what is being typed: the next change of the same name joins the last one
  run?: string
}

export const MAX_UNDO = 100

export function startHistory<T>(doc: T): History<T> {
  return { present: doc, past: [], future: [], lastBy: 'person' }
}

/** A change: the document before it goes on the stack, and what was undone before cannot be redone any more. */
export function commit<T>(h: History<T>, next: T, by: ChangeBy = 'person', run?: string): History<T> {
  if (Object.is(next, h.present)) return h
  if (run && run === h.run && h.past.length) return { ...h, present: next }
  const past = [...h.past, { doc: h.present, by: h.lastBy }]
  return { present: next, past: past.length > MAX_UNDO ? past.slice(past.length - MAX_UNDO) : past, future: [], lastBy: by, run }
}

export function canUndo<T>(h: History<T>): boolean {
  return h.past.length > 0
}

export function canRedo<T>(h: History<T>): boolean {
  return h.future.length > 0
}

export function undo<T>(h: History<T>): History<T> {
  const back = h.past[h.past.length - 1]
  if (!back) return h
  return { present: back.doc, past: h.past.slice(0, -1), future: [{ doc: h.present, by: h.lastBy }, ...h.future], lastBy: back.by }
}

export function redo<T>(h: History<T>): History<T> {
  const again = h.future[0]
  if (!again) return h
  return { present: again.doc, past: [...h.past, { doc: h.present, by: h.lastBy }], future: h.future.slice(1), lastBy: again.by }
}

// ---- the draft kept in the tab ----

export interface StoredDraft<T> {
  v: 1
  // the version of the dashboard the draft was made on (0 for a new one): the screens offer it back over a later one
  // too, and say which it was made on
  base: number
  doc: T
  visibility: Visibility
  teams?: TeamRef[]
  // "view only" as chosen in Settings, kept only where it differs from the saved one
  editAccess?: EditAccess
  // the id of the AI draft card whose document this is, so a restored draft still names it in the save dialog
  ai?: string
  // the id of the person who made it: a tab outlives a sign-out, and another person's draft is never offered
  owner?: string
}

export interface Storage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const PREFIX = 'kubeast.dashboards.draft.'

export const draftKey = (id: string | undefined): string => `${PREFIX}${id ?? 'new'}`

// A tab's storage can be full, off or missing: keeping a draft is best effort and never stops an edit.
export function saveDraft<T>(store: Storage | undefined, key: string, draft: StoredDraft<T>): boolean {
  try {
    if (!store) return false
    store.setItem(key, JSON.stringify(draft))
    return true
  } catch {
    // no room or no storage: the screen says so, and the page's own leave warning still holds
    return false
  }
}

export function clearDraft(store: Storage | undefined, key: string): void {
  try {
    store?.removeItem(key)
  } catch {
    // nothing to clear
  }
}

/**
 * The view's live edit goes to the full editor: its unsaved document (the one that differs from the saved one) is kept
 * in the tab under the editor's own key, which the editor reads on opening as a draft kept by a reload, so what was
 * changed on the view is still there. Nothing is kept when the live document is the saved one.
 */
export function handOverLiveDraft<T>(store: Storage | undefined, id: string | undefined, base: number, saved: T, live: T | null, visibility: Visibility, teams?: TeamRef[], owner?: string): boolean {
  if (live === null || JSON.stringify(live) === JSON.stringify(saved)) return false
  saveDraft(store, draftKey(id), { v: 1, base, doc: live, visibility, ...(teams ? { teams } : {}), ...(owner ? { owner } : {}) })
  return true
}

/** The tab's own storage, which a browser may refuse (private windows, a policy). */
export function sessionStore(): Storage | undefined {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

/**
 * The draft kept under a key when it is whole, was made by this person and on this version (null: on any version, for
 * a screen that says a newer one is saved and lets the save be refused); anything else reads as none.
 */
export function loadDraft<T>(store: Storage | undefined, key: string, base: number | null, owner?: string): StoredDraft<T> | null {
  let raw: string | null
  try {
    raw = store?.getItem(key) ?? null
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const d = JSON.parse(raw) as Partial<StoredDraft<T>>
    if (d && d.v === 1 && (base === null || d.base === base) && d.owner === owner &&(d.visibility === 'private' || d.visibility === 'shared' || d.visibility === 'team') && d.doc && typeof d.doc === 'object') {
      // teams kept by name (before they were ids) are not teams: the draft stays, without them
      const teams = Array.isArray(d.teams) && d.teams.every((x) => x && typeof x.id === 'number' && typeof x.name === 'string') ? d.teams : undefined
      const ai = typeof d.ai === 'string' && d.ai !== '' && d.ai.length <= 64 ? d.ai : undefined
      const editAccess = d.editAccess === 'owner' || d.editAccess === 'inherit' ? d.editAccess : undefined
      return { ...d, teams, ai, editAccess } as StoredDraft<T>
    }
  } catch {
    // a broken value is no draft
  }
  return null
}
