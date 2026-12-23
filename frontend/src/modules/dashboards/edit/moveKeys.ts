// The keyboard's way to drag a panel, as a pointer drags it (WCAG 2.2 SC 2.5.7, and the pick-up, move, drop pattern
// of the APG's sortable lists): Space or Enter on a panel's move button picks the panel up, the arrows move it a
// column or past the panel above or below, Shift with the arrows makes it wider, narrower, taller or shorter, Space or
// Enter puts it down, and Escape puts it back where it was picked up. Each step says where the panel is now, for a
// screen reader (the editor's live region); a pointer drag goes through the same moves (pointer.ts).

import type { TFunction } from 'i18next'

import { nudge, resize, type Direction, type EditItem, type Rect } from './layoutEdit'

export interface Held {
  panel: string
  // the section's items as they were when it was picked up, for Escape
  start: EditItem[]
}

export type Said = 'pickedUp' | 'moved' | 'resized' | 'dropped' | 'cancelled' | 'edge'

export interface MoveStep {
  held: Held | null
  items: EditItem[]
  // what to say, with the panel's place after the step
  said?: { what: Said; at: Rect }
  // the key was the editor's: the browser's own action (scrolling, a click on Space) does not run
  handled: boolean
}

const DIRECTIONS: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }

function rectOf(items: EditItem[], panel: string): Rect {
  const i = items.find((x) => x.panel === panel)
  return i ? { x: i.x, y: i.y, w: i.w, h: i.h } : { x: 0, y: 0, w: 0, h: 0 }
}

/** One key on a panel's move button, while it is held or not. */
export function moveKey(held: Held | null, items: EditItem[], panel: string, key: string, shift: boolean): MoveStep {
  const pick = key === ' ' || key === 'Enter'
  if (!held || held.panel !== panel) {
    if (!pick) return { held, items, handled: false }
    return { held: { panel, start: items }, items, said: { what: 'pickedUp', at: rectOf(items, panel) }, handled: true }
  }
  if (pick) return { held: null, items, said: { what: 'dropped', at: rectOf(items, panel) }, handled: true }
  if (key === 'Escape') return { held: null, items: held.start, said: { what: 'cancelled', at: rectOf(held.start, panel) }, handled: true }
  const dir = DIRECTIONS[key]
  if (!dir) return { held, items, handled: false }
  const next = shift ? resize(items, panel, dir) : nudge(items, panel, dir)
  if (next === items) return { held, items, said: { what: 'edge', at: rectOf(items, panel) }, handled: true }
  return { held, items: next, said: { what: shift ? 'resized' : 'moved', at: rectOf(next, panel) }, handled: true }
}

/** What a step says, with the panel's place in the words the grid shows (columns and lines from 1). */
export function sayStep(t: TFunction, what: Said, title: string, at: Rect): string {
  const place = { title, col: at.x + 1, line: at.y + 1, w: at.w, h: at.h }
  switch (what) {
    case 'pickedUp': return t('dashboards.edit.move.pickedUp', place)
    case 'moved': return t('dashboards.edit.move.moved', place)
    case 'resized': return t('dashboards.edit.move.resized', place)
    case 'dropped': return t('dashboards.edit.move.dropped', place)
    case 'cancelled': return t('dashboards.edit.move.cancelled', place)
    case 'edge': return t('dashboards.edit.move.edge', place)
  }
}

/** A held panel put down where it is (its button lost the focus): the moves stand. */
export function letGo(held: Held | null, items: EditItem[]): MoveStep {
  if (!held) return { held, items, handled: false }
  return { held: null, items, said: { what: 'dropped', at: rectOf(items, held.panel) }, handled: false }
}
