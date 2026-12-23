// Temporary dashboards (docs/dashboards.md): the choices a new dashboard's editor offers for how long it lasts, and the
// words for an end. The service sets the end and refuses any other number of hours; these are the screen's own choices.

import type { DashboardSummary } from './model'

/** The name /cluster/features gives (modules.enabled) while the service has temporary dashboards on. */
export const TEMPORARY_MODULE = 'dashboards-temporary'

/** Whether the new-dashboard screen may ask the service for the limits: only while /cluster/features names the switch, so
 *  with it off (or the list not yet in) the screen makes no read for it, and only for a person who may write a dashboard
 *  somewhere, as the service answers no one else: the screen already says they may not write. */
export function mayAskLimits(isNew: boolean, modules: { names: readonly string[]; known: boolean }, mayWrite: boolean): boolean {
  return isNew && mayWrite && modules.known && modules.names.includes(TEMPORARY_MODULE)
}

const STEPS = [1, 4, 24, 72, 168] as const

/** The hours to choose from: the usual steps within the most the service allows, and that most itself. */
export function hourChoices(maxHours: number): number[] {
  const max = Math.floor(maxHours)
  if (!(max >= 1)) return []
  const out: number[] = STEPS.filter((h) => h < max)
  out.push(max)
  return out
}

/** Whole days read as days, any other as hours: [count, unit] for the choice's label. */
export function hourLabel(hours: number): { key: 'choice' | 'choiceDays'; count: number } {
  return hours >= 24 && hours % 24 === 0 ? { key: 'choiceDays', count: hours / 24 } : { key: 'choice', count: hours }
}

/** A list row is a temporary dashboard: the service named an end. */
export const isTemporary = (d: Pick<DashboardSummary, 'expires_at'>): boolean => !!d.expires_at
