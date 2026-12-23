// What the view screen offers around a panel and a dashboard, as functions of what the screen knows, so that each switch-off
// is held by a test: an item that is not offered is not drawn and reads nothing. The screen (DashboardViewPage) calls these
// and nothing else decides it.

import { kioskRequested } from '@/utils/kiosk'
import { changesSomewhere, limitedOn, type Grants } from './access'
import { seedOfPanel, type RuleSeed } from './alerts/ruleDraft'
import type { Panel } from './model'

export interface MenuIn {
  panel: Panel | undefined
  // the panel opened large (a window of its own with a short menu)
  large: boolean
  // the dashboard's edit mode
  editing: boolean
  // an AI draft that is not saved: nothing is made from it
  preview?: boolean
  // the cluster the panel reads
  cluster: string
  // /auth/me; not yet read is unknown
  me: Grants | undefined
}

/**
 * The start of an alert rule draft for the panel, or none: the menu line is not offered. Not in the edit mode or a large
 * window, not before the person's grants are known, and not for a grant limited to namespaces (the past read is a
 * cluster-wide query, which the pool refuses it). The sources (Prometheus, the AI chat, the rule kind) are asked by the
 * menu line itself, only once the menu is open.
 */
export function ruleSeedOf(i: MenuIn): RuleSeed | null {
  if (!i.panel || i.large || i.editing || i.preview || !i.me || !i.cluster || limitedOn(i.me, i.cluster)) return null
  return seedOfPanel(i.panel)
}

/** "Copy panel to another dashboard" opens the window of targets only where the person may change some dashboard; elsewhere it keeps copying to the clipboard. */
export function copyToOpens(i: MenuIn): boolean {
  return !!i.panel && !i.large && !i.editing && !i.preview && changesSomewhere(i.me)
}

/** The picture lines (PNG, PDF) of a panel: a drawn panel of the view, which nothing is read for. */
export function pictureOffered(i: Pick<MenuIn, 'panel' | 'large' | 'editing'>): boolean {
  return !!i.panel && !i.large && !i.editing
}

/** The address asks for a kiosk and the screen is not being edited: the head and the way back are left out. */
export function kioskHides(search: string, editing: boolean): boolean {
  return !editing && kioskRequested(search)
}

/** The event the "p i" key sends to the panel under the pointer, named by the name its box carries: the panel opens or closes its query inspector (the state stays the panel's own). */
export const INSPECT_EVENT = 'kubeast:panel-inspect'

/** Whether an inspect event is for the panel of this box name. */
export const inspectFor = (e: Event, name: string): boolean => (e as CustomEvent<string>).detail === name

/** A panel's listener for the inspect event: runs `toggle` only for its own box name; returns the function that removes it. */
export function listenInspect(target: EventTarget, name: string, toggle: () => void): () => void {
  const on = (e: Event) => { if (inspectFor(e, name)) toggle() }
  target.addEventListener(INSPECT_EVENT, on)
  return () => target.removeEventListener(INSPECT_EVENT, on)
}

/** Sends the inspect event for a box name. */
export function inspectPanel(target: EventTarget, name: string): void {
  target.dispatchEvent(new CustomEvent<string>(INSPECT_EVENT, { detail: name }))
}

/** The event the "p x" key sends to the panel under the pointer: the panel opens its own Explore address (the menu's item, which it alone knows). */
export const EXPLORE_EVENT = 'kubeast:panel-explore'

/** Where "p x" goes: the panel's Explore address, as the menu's item has it, and nowhere when the menu says why Explore opens nothing (another cluster). */
export const exploreKeyTarget = (to: string | null, blocked?: string): string | null => (to && !blocked ? to : null)

/** A panel's listener for the Explore event: runs `open` only for its own box name; returns the function that removes it. */
export function listenExplore(target: EventTarget, name: string, open: () => void): () => void {
  const on = (e: Event) => { if (inspectFor(e, name)) open() }
  target.addEventListener(EXPLORE_EVENT, on)
  return () => target.removeEventListener(EXPLORE_EVENT, on)
}

/** Sends the Explore event for a box name. */
export function explorePanel(target: EventTarget, name: string): void {
  target.dispatchEvent(new CustomEvent<string>(EXPLORE_EVENT, { detail: name }))
}

/** The element a panel's picture is made of: the panel's own box on the view, by the name the box carries. */
export function panelBox(root: ParentNode, name: string): HTMLElement | null {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-panel]'))) if (el.dataset.panel === name) return el
  return null
}
