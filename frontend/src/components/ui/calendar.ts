// Calendar days in the viewer's time zone, typed and shown as utils/time does (YYYY-MM-DD).
import { parseTypedTime } from '@/utils/time'

const pad = (n: number) => String(n).padStart(2, '0')

export const dayText = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
/** The day of a typed `YYYY-MM-DD[ HH:mm]`, null when it names none. */
export const dayOf = (text: string): Date | null => parseTypedTime(text.trim().slice(0, 10))
/** The `HH:mm` after the day, '' without one. */
export const timeOf = (text: string): string => /[ T](\d{2}:\d{2})$/.exec(text.trim())?.[1] ?? ''

/** A picked day as a date-time field takes it: the field's own time kept, else the edge of the day. */
export const withEdge = (day: string, current: string, edge?: 'start' | 'end') => (edge ? `${day} ${timeOf(current) || (edge === 'end' ? '23:59' : '00:00')}` : day)

export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
export const monthStart = (d: Date, shift = 0) => new Date(d.getFullYear(), d.getMonth() + shift, 1)
/** n months on, on the same day or the month's last one. */
export function addMonths(d: Date, n: number): Date {
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate()
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last))
}

/** The weeks of a month, null outside it; `weekStart` is 0 (Sunday) to 6. */
export function monthWeeks(month: Date, weekStart = 0): (Date | null)[][] {
  const lead = (monthStart(month).getDay() - weekStart + 7) % 7
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const cells: (Date | null)[] = Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) =>
    i < lead || i >= lead + days ? null : new Date(month.getFullYear(), month.getMonth(), i - lead + 1))
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7))
}

/** The day the focus goes to for a key in the grid, null for a key that moves nothing. */
export function moveDay(key: string, from: Date, shift: boolean, weekStart = 0): Date | null {
  const inWeek = (from.getDay() - weekStart + 7) % 7
  switch (key) {
    case 'ArrowLeft': return addDays(from, -1)
    case 'ArrowRight': return addDays(from, 1)
    case 'ArrowUp': return addDays(from, -7)
    case 'ArrowDown': return addDays(from, 7)
    case 'Home': return addDays(from, -inWeek)
    case 'End': return addDays(from, 6 - inWeek)
    case 'PageUp': return addMonths(from, shift ? -12 : -1)
    case 'PageDown': return addMonths(from, shift ? 12 : 1)
    default: return null
  }
}

/** A day pressed in a range: the first press starts it, the next ends it; a day before the start starts over. */
export function pickRange(start: string, end: string, day: string): [string, string] {
  if (!start || end || day < start) return [day, '']
  return [start, day]
}
