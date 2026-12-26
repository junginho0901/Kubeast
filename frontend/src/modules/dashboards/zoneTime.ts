// The times of a dashboard's data in the zone the page draws them in (its time axis and its time picker), so a time
// read off a graph is the same time in a tooltip, a table, a note's field and the list of notes. The zone is the one
// the view, Explore, profiles and editor pages show; a panel given no zone of its own draws in it too, so its axis and
// its text agree. Elsewhere, and for `browser` or none, the times are the viewer's own, as utils/time writes them.
// Times of the console itself (saved, viewed, read at) use utils/time.

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { formatTime as viewerTime } from '@/utils/time'
import { utcOffsetSec } from './layout'
import { offsetText } from './timeRange'

let shown = ''
// the zone of a view drawn inside that page (an AI draft's picture): the data's times are its own while it is on the screen
let inside: string | null = null
const readers = new Set<() => void>()
const show = (zone: string | null, within: boolean): void => {
  if (within) inside = zone
  else shown = zone ?? ''
  readers.forEach((read) => read())
}
const subscribe = (read: () => void): (() => void) => {
  readers.add(read)
  return () => { readers.delete(read) }
}

/** The zone the page on screen draws its data in: '' or 'browser' is the viewer's own. `within`: a view drawn inside another screen, whose own zone is back once it is gone. */
export function useShownZone(zone: string, within = false): void {
  if (within) inside = zone
  else shown = zone
  useEffect(() => {
    show(zone, within)
    return () => show(null, within)
  }, [zone, within])
}

export const shownZone = (): string => inside ?? shown

/**
 * The published zone, drawn again when it changes. A screen that publishes none is first drawn before the page it
 * replaces has let go of its zone; reading it this way draws that screen once more after.
 */
export const usePublishedZone = (): string => useSyncExternalStore(subscribe, shownZone, shownZone)

export const isViewerZone = (zone: string): boolean => zone === '' || zone === 'browser'

/** `YYYY-MM-DD HH:mm:ss` as the zone's clock shows the moment, `-` without a time (utils/time formatTime's rules). */
export function formatTime(value: string | number | Date | null | undefined, zone: string = shownZone()): string {
  const text = viewerTime(value)
  if (text === '-' || isViewerZone(zone)) return text
  const ms = new Date(value as string | number | Date).getTime()
  return new Date(ms + utcOffsetSec(zone, ms) * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

/** The zone as the time picker writes it: its name and its offset at the moment. */
export function zoneLabel(zone: string, atMs: number, browserName: string): string {
  const z = zone || 'browser'
  return `${z === 'browser' ? browserName : z === 'utc' ? 'UTC' : z} (${offsetText(utcOffsetSec(z, atMs))})`
}

// a date and time that names no offset, and one that does (a number of milliseconds too)
const NAIVE = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)$/
const ABSOLUTE = /^(?:\d{12,}|\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d))$/

/**
 * The moment the zone's clock shows a typed date and time: the earlier one where the clocks show it twice, null where
 * they skip it, where it is no date and time and where it names an offset of its own.
 */
export function instantOfText(text: string, zone: string): number | null {
  const m = NAIVE.exec(text.trim())
  if (!m) return null
  if (isViewerZone(zone)) {
    // the browser's own reading is the earlier moment too, and moves a skipped time past the change
    const at = new Date(`${m[1]}T${m[2]}`)
    const two = (n: number) => String(n).padStart(2, '0')
    const back = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`
    return Number.isNaN(at.getTime()) || back !== `${m[1]}T${m[2].slice(0, 5)}` ? null : at.getTime()
  }
  const wall = Date.parse(`${m[1]}T${m[2]}Z`)
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 10) !== m[1]) return null
  // the offsets in force a day before and a day after are the ones a change around the moment can give it
  const found = [-86_400_000, 86_400_000]
    .map((by) => wall - utcOffsetSec(zone, wall + by) * 1000)
    .filter((at) => at + utcOffsetSec(zone, at) * 1000 === wall)
  return found.length > 0 ? Math.min(...found) : null
}

export const isNaiveTime = (text: string): boolean => NAIVE.test(text.trim())

/** A date and time the zone's clocks never show. */
export const isSkippedTime = (text: string, zone: string): boolean => isNaiveTime(text) && instantOfText(text, zone) === null

/** A dashboard's default range as a tab's draft keeps it: what was typed and not yet left, made the moment it names. */
export function keptRange(time: { from: string; to: string }, typed: ReadonlySet<string>, zone: string): { from: string; to: string } {
  const kept = (text: string) => (typed.has(text) ? absoluteText(text, zone) : text)
  return { from: kept(time.from), to: kept(time.to) }
}

/** A typed date and time as the moment it names in the zone (RFC 3339, UTC); anything else as it is. */
export function absoluteText(text: string, zone: string): string {
  const at = instantOfText(text, zone)
  return at === null ? text.trim() : new Date(at).toISOString().replace('.000Z', 'Z')
}

/**
 * What a range's field shows for a value of the address: a moment as the zone's clock shows it, and a time without an
 * offset, which is the viewer's, the same way in a zone of its own; a relative time and a date as written.
 */
export function fieldText(value: string, zone: string): string {
  const s = value.trim()
  if (ABSOLUTE.test(s)) return formatTime(/^\d+$/.test(s) ? Number(s) : s, zone)
  // one the zone's clocks skip stays as written, to be said as such
  if (!isViewerZone(zone) && NAIVE.test(s) && !isSkippedTime(s, zone)) return formatTime(s.replace(' ', 'T'), zone)
  return value
}

/** A range field outside the picker: the value shown in the zone, and what was typed made a moment when it is left. */
export function useZoneField(value: string, zone: string, onChange: (next: string) => void) {
  // the text as last typed: a value that is no longer it (undone, another pick) is not being typed
  const typed = useRef<string | null>(null)
  const typing = typed.current === value
  const commit = (): string => {
    if (typed.current !== value) return value
    typed.current = null
    const next = absoluteText(value, zone)
    onChange(next)
    return next
  }
  return {
    input: {
      value: typing ? value : fieldText(value, zone),
      onChange: (e: { target: { value: string } }) => {
        typed.current = e.target.value
        onChange(e.target.value)
      },
      onBlur: () => { commit() },
    },
    commit,
  }
}
