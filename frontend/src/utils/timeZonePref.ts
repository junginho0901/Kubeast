import { useSyncExternalStore } from 'react'

// The viewer's own time zone for dashboards that set none: kept in this browser beside the colour mode, never sent to the
// server. '' is "the browser's own". A browser that will not keep it holds the choice for this page only (`kept()` says so).

export const TIME_ZONE_KEY = 'kubeast.timeZone'

const listeners = new Set<() => void>()
let heldHere: string | null = null
let notKept = false

/** Whether a name is a zone this browser knows ('' and 'browser' are not names: they mean no choice). */
export function knownZone(zone: string): boolean {
  if (zone === '' || zone === 'browser') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/** For tests: forget a choice held in this page's memory. */
export function forgetTimeZoneHeldHere(): void {
  heldHere = null
  notKept = false
}

/** The zone chosen ('' for none or for a name not known). */
export function getTimeZone(): string {
  if (heldHere !== null) return knownZone(heldHere) ? heldHere : ''
  try {
    const v = localStorage.getItem(TIME_ZONE_KEY) ?? ''
    return knownZone(v) ? v : ''
  } catch {
    return ''
  }
}

/** The browser would not keep the last choice. */
export const timeZoneKept = (): boolean => !notKept

export function setTimeZone(zone: string): void {
  const next = knownZone(zone) ? zone : ''
  try {
    if (next === '') localStorage.removeItem(TIME_ZONE_KEY)
    else localStorage.setItem(TIME_ZONE_KEY, next)
    heldHere = null
    notKept = false
  } catch {
    heldHere = next
    notKept = true
  }
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key !== TIME_ZONE_KEY) return
    heldHere = null
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useTimeZone(): string {
  return useSyncExternalStore(subscribe, getTimeZone, () => '')
}

/**
 * The zone a dashboard is drawn in: the address's `?tz` first (browser included), then the one the dashboard names (empty or
 * `browser` mean the viewer's side, so the viewer's own zone comes next), then the viewer's own, else '' (the browser's). A name
 * the browser does not know draws in the browser's zone, as before.
 */
export function zoneOrder(i: { asked: string | null; dashboard: string | undefined; mine: string; valid: (z: string) => boolean }): string {
  const pick = (z: string) => (i.valid(z) ? z : '')
  if (i.asked !== null) return pick(i.asked)
  const own = i.dashboard ?? ''
  if (own !== '' && own !== 'browser') return pick(own)
  return i.mine !== '' ? pick(i.mine) : ''
}
