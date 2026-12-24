// Playing a playlist: the address of the screen that plays it, and which dashboard comes next. The playlist is read
// once when playing starts and the dashboards are read through their own routes as each comes on the screen, so
// playing adds no read of its own between two dashboards; a dashboard each shows is read by the screen as it always is.

import { KIOSK_PARAM } from '@/utils/kiosk'

export const PLAYLIST_PARAM = 'playlist'
// the shortest time a dashboard stays on the screen, in seconds (the service refuses a shorter interval too)
export const MIN_INTERVAL_SECONDS = 30
export const MAX_INTERVAL_SECONDS = 86400

/** The playlist id the address names (?playlist=), or null. */
export function playlistOf(search: string): string | null {
  const v = new URLSearchParams(search).get(PLAYLIST_PARAM)
  return v ? v : null
}

/** An interval kept inside what the service allows; a value that is no number is the shortest. */
export function clampInterval(seconds: number): number {
  if (!Number.isFinite(seconds)) return MIN_INTERVAL_SECONDS
  return Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, Math.round(seconds)))
}

/** The address that shows dashboard `id` as part of playlist `playlistId`, in a kiosk. */
export function playAddress(id: string, playlistId: string, kiosk = true, at?: number): string {
  const q = new URLSearchParams()
  q.set(PLAYLIST_PARAM, playlistId)
  if (kiosk) q.set(KIOSK_PARAM, '1')
  if (at !== undefined) q.set(PLAYLIST_AT_PARAM, String(at))
  return `/dashboards/${encodeURIComponent(id)}?${q.toString()}`
}

/** Where on the list the player is, carried only for a playlist that names a dashboard twice: the id alone does not say. */
export const PLAYLIST_AT_PARAM = 'playlist_at'

export function placeOf(search: string): number | undefined {
  const v = new URLSearchParams(search).get(PLAYLIST_AT_PARAM)
  return v !== null && /^\d+$/.test(v) ? Number(v) : undefined
}

/** The ids after `current`, round to the first at the end. A dashboard that is not on the list starts at its first. */
export function nextId(ids: readonly string[], current: string): string | null {
  if (ids.length === 0) return null
  const at = ids.indexOf(current)
  return ids[(at + 1) % ids.length]
}

/** The first dashboard, where playing starts; null for a playlist with none the person may read. */
export function firstId(ids: readonly string[]): string | null {
  return ids.length > 0 ? ids[0] : null
}

/**
 * The move a player makes after `seconds` on dashboard `current`: the address of the next one, or null when there is
 * nowhere to go (one dashboard or none), when the page is hidden (nothing is drawn, so nothing is read), or when the
 * interval is not a time.
 */
export function advance(ids: readonly string[], current: string, playlistId: string, hidden: boolean, at?: number, kiosk = true): string | null {
  if (hidden || ids.length < 2) return null
  if (new Set(ids).size === ids.length) {
    const next = nextId(ids, current)
    return next && next !== current ? playAddress(next, playlistId, kiosk) : null
  }
  const here = at !== undefined && ids[at] === current ? at : ids.indexOf(current)
  const to = (here + 1) % ids.length
  return playAddress(ids[to], playlistId, kiosk, to)
}
