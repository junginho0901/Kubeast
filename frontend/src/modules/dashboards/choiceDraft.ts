import { ALL } from './variables'

/** How far left a list opened from its button moves to stay in the window, 8px from its edges; `was` is the move it has now. */
export function listShift(rect: { left: number; right: number }, was: number, windowWidth: number): number {
  return Math.min(0, Math.max(windowWidth - 8 - (rect.right - was), 8 - (rect.left - was)))
}

/** A multi-value pick as one tick changes it: All stands alone, and a value ticked takes All off. */
export function tick(base: string[], v: string, on: boolean): string[] {
  if (v === ALL) return on ? [ALL] : []
  const rest = base.filter((x) => x !== ALL && x !== v)
  return on ? [...rest, v] : rest
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))

/** What a closing multi-value picker hands on: the ticks as one change, or nothing when they are the value already or leave a required variable empty. */
export function settle(draft: string[] | null, value: string[], required?: boolean): string[] | null {
  if (!draft || same(draft, value)) return null
  if (required && draft.length === 0) return null
  return draft
}
