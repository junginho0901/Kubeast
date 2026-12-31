// How a logs panel shows a line, from the panel's own options and the lines it holds: the time at a resolution, the
// labels that are not common to every line, colour for the parts of a line, the columns of chosen fields and the
// counts of a field's values. All of it is work on lines already held; nothing is read, and the text of a line only
// ever becomes text pieces (never markup).

import type { LogSearchLine } from '@/services/api/types'
import { formatTime } from '../zoneTime'
import type { Counted, Dedup } from '../panels/logLines'
import type { LineLevel } from './levels'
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

const own = (bag: Record<string, string> | undefined, key: string): string => (bag && Object.prototype.hasOwnProperty.call(bag, key) ? bag[key] : '')

/**
 * The values of chosen fields for a line: a label name, a level or `json.<path>`, and where the line has none of those the
 * stream label or other field of that name; '' where it has neither.
 */
export function columnValues(line: LogSearchLine, level: LineLevel, fields: string[]): string[] {
  const field = (f: string): Field => (f === 'level' || f === 'namespace' || f === 'pod' || f === 'container' || f === 'service' ? f : f.startsWith('json.') ? (f as Field) : `json.${f}`)
  return fields.map((f) => valueOf(line, level, field(f)) || own(line.streamLabels, f) || own(line.fields, f))
}

// a stream label that says the level is said by the level itself
const LEVEL_LABELS = new Set(['level', 'detected_level'])

/**
 * The stream labels every one of the lines that has any holds the same value of, and each line's others as `name=value`
 * (null for a line with no stream labels, as from a server that sends none). Each stream is worked out once.
 */
export function streamSplit(lines: LogSearchLine[]): { common: string[]; unique: (line: LogSearchLine) => string[] | null } {
  const sets = new Set(lines.flatMap((l) => (l.streamLabels ? [l.streamLabels] : [])))
  const [first, ...rest] = sets
  const labelled = lines.filter((l) => l.streamLabels).length
  const shared = new Set(labelled > 1 && first ? Object.keys(first).filter((k) => !LEVEL_LABELS.has(k) && rest.every((s) => own(s, k) === first[k])) : [])
  const made = new Map<Record<string, string>, string[]>()
  return {
    common: [...shared].map((k) => `${k}=${first![k]}`),
    unique: (l) => {
      const set = l.streamLabels
      if (!set) return null
      let out = made.get(set)
      if (!out) made.set(set, (out = Object.entries(set).filter(([k]) => !shared.has(k) && !LEVEL_LABELS.has(k)).map(([k, v]) => `${k}=${v}`)))
      return out
    },
  }
}

const ISO_TIME = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g

/**
 * The documented rules of "exact" (the same text once ISO times are taken out) and "signature" (the same punctuation and
 * white space): only lines that follow each other are folded.
 */
export function dedupRuns<T extends { line: string }>(lines: T[], how: Dedup): Counted<T>[] {
  const out: Counted<T>[] = []
  let last: string | undefined
  for (const line of lines) {
    const key = how === 'signature' ? line.line.replace(/[^\p{P}\p{S}\s]+/gu, '') : line.line.replace(ISO_TIME, '')
    if (key === last) {
      const run = out[out.length - 1]
      run.count++
      run.folded.push(line)
    } else out.push({ line, count: 1, folded: [] })
    last = key
  }
  return out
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
  // the switches that change what a key draws: without them the panel draws as before
  const draw = (o['kubeast.draw'] ?? {}) as { labels?: unknown; fieldsOnly?: unknown; dedup?: unknown }
  return {
    streamLabelRule: draw.labels === 'unique',
    fieldsOnly: draw.fieldsOnly === true,
    documentedDedup: draw.dedup === 'grafana',
    controls: o.showControls !== false,
    download: o.allowDownload !== false,
    resolution: resolutionOf(o.timestampResolution),
    showLevel: typeof o.showLevel === 'boolean' ? o.showLevel : o.showLogLevel !== false,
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
export function valueStats(lines: LogSearchLine[], levels: LineLevel[], field: Field, top = 5): { values: { value: string; count: number }[]; of: number; more: number } {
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
