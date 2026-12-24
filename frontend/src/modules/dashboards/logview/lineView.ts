// How a logs panel shows a line, from the panel's own options and the lines it holds: the time at a resolution, the
// labels that are not common to every line, colour for the parts of a line, the columns of chosen fields and the
// counts of a field's values. All of it is work on lines already held; nothing is read, and the text of a line only
// ever becomes text pieces (never markup).

import type { LogSearchLine } from '@/services/api/types'
import { formatTime } from '../zoneTime'
import type { LogLevel } from '../panels/logLines'
import { valueOf, type Field } from './facets'

export type TimeResolution = 'ms' | 'ns'

/** The resolution an option names: ms or ns, else none (the time as before, to the second). */
export const resolutionOf = (v: unknown): TimeResolution | undefined => (v === 'ms' || v === 'ns' || v === 'Milliseconds' || v === 'Nanoseconds' ? (v === 'ms' || v === 'Milliseconds' ? 'ms' : 'ns') : undefined)

/**
 * The time of a line: the second as before, with the fraction the line's own time text has, three digits for ms and up to
 * nine for ns (a time with fewer digits is padded with zeros, one with none shows zeros).
 */
export function timeText(ts: string, resolution?: TimeResolution): string {
  const base = formatTime(ts)
  if (!resolution || base === '-') return base
  const digits = resolution === 'ms' ? 3 : 9
  const m = /\.(\d+)/.exec(ts)
  return `${base}.${(m?.[1] ?? '').padEnd(digits, '0').slice(0, digits)}`
}

export type LabelName = 'namespace' | 'pod' | 'container'
const LABELS: LabelName[] = ['namespace', 'pod', 'container']

/** The labels every line holds the same value of (shown once), and each line's others ("unique labels"). */
export function labelSplit(lines: LogSearchLine[]): { common: { name: LabelName; value: string }[]; unique: (line: LogSearchLine) => string } {
  const common: { name: LabelName; value: string }[] = []
  const shared = new Set<LabelName>()
  if (lines.length > 1) {
    for (const name of LABELS) {
      const first = lines[0][name]
      if (first && lines.every((l) => l[name] === first)) {
        common.push({ name, value: first })
        shared.add(name)
      }
    }
  }
  return { common, unique: (l) => LABELS.filter((n) => !shared.has(n)).map((n) => l[n]).filter(Boolean).join('/') }
}

export type Tone = 'string' | 'number' | 'key' | 'comment'
export interface Piece {
  text: string
  tone?: Tone
}

// a quoted string, a comment to the end of a line, a key= or "key": word (at most 64 characters, so a word with no `=`
// after it is tried over 64 characters from each place, not over the rest of the line), a number
const TOKEN = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\s(?:#|\/\/).*$)|([A-Za-z_][\w.-]{0,63})(?==|:\s)|(\b-?\d+(?:\.\d+)?(?:[a-zA-Z%]{0,3})?\b)/gm

/** How much of a text is coloured: the first characters; the rest stays plain text, so the work is bounded by this and not by the line. */
export const TONE_MAX_CHARS = 4096

/** The text cut into pieces by what each is: strings, numbers, keys and comments (the rest has no tone). */
export function tonePieces(whole: string): Piece[] {
  // the cut falls before a high surrogate, so a character of two code units is not torn in two
  let cut = TONE_MAX_CHARS
  if (whole.length > cut) {
    const unit = whole.charCodeAt(cut - 1)
    if (unit >= 0xd800 && unit <= 0xdbff) cut--
  }
  const text = whole.length > cut ? whole.slice(0, cut) : whole
  const out = tonePiecesOf(text)
  if (whole.length > cut) out.push({ text: whole.slice(cut) })
  return out
}

function tonePiecesOf(text: string): Piece[] {
  const out: Piece[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) })
    out.push({ text: m[0], tone: m[1] ? 'string' : m[2] ? 'comment' : m[3] ? 'key' : 'number' })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out.length > 0 ? out : [{ text }]
}

/** The values of chosen fields for a line: a label name, a level or `json.<path>`, '' where the line has none. */
export function columnValues(line: LogSearchLine, level: LogLevel, fields: string[]): string[] {
  const field = (f: string): Field => (f === 'level' || f === 'namespace' || f === 'pod' || f === 'container' || f === 'service' ? f : f.startsWith('json.') ? (f as Field) : `json.${f}`)
  return fields.map((f) => valueOf(line, level, field(f)))
}

/** The fields an option names, as text, at most `max` of them. */
export function fieldsOf(v: unknown, max = 6): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, max) : []
}

/**
 * What a logs panel reads of its options, each as Grafana's logs panel writes it and none set = as before: the time's resolution,
 * the level, a small font, the fields shown as columns, the syntax colours, the labels column's rule (no key: every label on
 * every line; the key, true or false: the labels the lines do not share, and true adds the shared ones above) and the details.
 */
export function logOptionsOf(o: Record<string, unknown>) {
  return {
    resolution: resolutionOf(o.timestampResolution),
    showLevel: o.showLogLevel !== false,
    small: o.fontSize === 'small',
    columns: fieldsOf(o.displayedFields),
    highlight: o.syntaxHighlighting === true,
    showCommon: o.showCommonLabels === true,
    uniqueRule: typeof o.showCommonLabels === 'boolean',
    detailsOn: o.enableLogDetails !== false,
    inline: o.detailsMode === 'inline',
  }
}

/** The most common values of a field among the lines, with their counts and the number of lines that have it. */
export function valueStats(lines: LogSearchLine[], levels: LogLevel[], field: Field, top = 5): { values: { value: string; count: number }[]; of: number; more: number } {
  const counts = new Map<string, number>()
  let of = 0
  lines.forEach((l, i) => {
    const v = valueOf(l, levels[i] ?? 'other', field)
    if (v === '') return
    of++
    counts.set(v, (counts.get(v) ?? 0) + 1)
  })
  const all = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  return { values: all.slice(0, top).map(([value, count]) => ({ value, count })), of, more: Math.max(0, all.length - top) }
}
