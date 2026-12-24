// What the number, time and tag boxes make of what they hold.

const pad = (n: number) => String(n).padStart(2, '0')

/** The minutes offered: every step, and the one the value has. */
export function minuteChoices(step: number, current: string): string[] {
  const all = Array.from({ length: Math.ceil(60 / step) }, (_, i) => pad(i * step))
  return current && !all.includes(current) ? [...all, current].sort() : all
}

/** The text one step on, kept inside the limits; from a text that is no number, the lower limit (or 0). */
export function stepped(text: string, by: number, min = -Infinity, max = Infinity): string {
  const now = text.trim() === '' ? NaN : Number(text)
  const next = Number.isFinite(now) ? now + by : Number.isFinite(min) ? min : 0
  return String(Math.min(max, Math.max(min, next)))
}

/** The tags with what was typed (commas part several) added, each once, no more than `max`. */
export function addTags(values: readonly string[], text: string, max = Infinity): string[] {
  const next = [...values]
  for (const tag of text.split(',').map((x) => x.trim())) if (tag && !next.includes(tag) && next.length < max) next.push(tag)
  return next
}
