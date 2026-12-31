// What the logs panel does with the lines it already holds: the level of a line, duplicates folded, a JSON line made
// readable and the address of one line. All of it is the browser's own work on the lines one read brought; nothing is
// read again. The level follows the AI log summary's rule (tool-server `pod_log_shape.go` levelOf), and
// `logLevel.cases.json` holds the two to the same lines.

import { podLineShape } from './podLineShape'
import { stripAnsi } from './ansi'

export type LogLevel = 'error' | 'warn' | 'other'

const LEVELS = 'trace|debug|info|notice|warn|warning|error|err|fatal|panic|critical|crit|emerg|alert'
// a level the line writes itself, read on the line's shape (numbers are <_>): level=, "level":, severity or a bracketed
// word in any case, a capitalised word, klog's letter
export const OWN: RegExp[] = [
  new RegExp(`(?:\\b(?:level|lvl|severity|loglevel)["']?\\s*[=:]\\s*["']?|\\[)(${LEVELS})\\b`, 'i'),
  /\b(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|PANIC|CRITICAL)\b/,
  /^([IWEF])<_> /,
]
const ERROR_WORDS = /\b(?:errors?|err|fatal|panic(?:ked)?|exception|traceback|critical|fail(?:ed|ure|s|ing)?|refused|denied|forbidden|unauthori[sz]ed|timed? ?out|unable|cannot|can't|could ?n[o']t|oom|out of memory|killed|crash(?:ed|ing)?|unreachable|unavailable|invalid|no such|not found)\b/i
const ERROR_CLASS = /[a-z](?:Error|Exception)\b|OutOfMemory|OOMKilled/
const WARN_WORDS = /\b(?:warn(?:ing)?|deprecated|retry(?:ing)?|retries|slow|throttl(?:ed|ing))\b/i

/** A line's level, read on its shape as tool-server's levelOf reads it: the one it writes itself (the first such word), else its words: error words, then warning words. */
export function logLevel(raw: string): LogLevel {
  const line = podLineShape(raw)
  let at = Infinity
  let word = ''
  for (const re of OWN) {
    const m = re.exec(line)
    if (m && m.index < at) {
      at = m.index
      word = m[1].toLowerCase()
    }
  }
  if (word) {
    if (['error', 'err', 'fatal', 'panic', 'critical', 'crit', 'emerg', 'alert', 'e', 'f'].includes(word)) return 'error'
    if (['warn', 'warning', 'w'].includes(word)) return 'warn'
    return 'other'
  }
  if (ERROR_WORDS.test(line) || ERROR_CLASS.test(line)) return 'error'
  if (WARN_WORDS.test(line)) return 'warn'
  return 'other'
}

export type Dedup = 'none' | 'exact' | 'numbers' | 'signature'

export const dedupOf = (v: unknown): Dedup => (v === 'exact' || v === 'numbers' || v === 'signature' ? v : 'none')

const keyOf = (line: string, how: Dedup): string => (how === 'exact' ? line : how === 'numbers' ? line.replace(/\d+/g, '<_>') : line.replace(/[^\p{L}]+/gu, ''))

export interface Counted<T> {
  line: T
  // how many lines this one stands for (itself included)
  count: number
  // the lines folded into this one (not itself), so an address naming one of them still finds the row that stands for it
  folded: T[]
}

/** The lines with the repeats folded into the first of them, in the order they came, each saying how many it stands for. */
export function dedupLines<T extends { line: string }>(lines: T[], how: Dedup): Counted<T>[] {
  if (how === 'none') return lines.map((line) => ({ line, count: 1, folded: [] }))
  const at = new Map<string, number>()
  const out: Counted<T>[] = []
  for (const line of lines) {
    const key = keyOf(line.line, how)
    const found = at.get(key)
    if (found === undefined) {
      at.set(key, out.length)
      out.push({ line, count: 1, folded: [] })
    } else {
      out[found].count++
      out[found].folded.push(line)
    }
  }
  return out
}

/** A line that is one JSON object written out with its indent; any other line as it is. */
export function prettyLine(line: string): string {
  const t = line.trim()
  if (!t.startsWith('{') || !t.endsWith('}')) return line
  try {
    const v = JSON.parse(t) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v, null, 2) : line
  } catch {
    return line
  }
}

// How far either side of a line the address's range reaches.
export const LINE_LINK_SPAN_MS = 5 * 60_000

/**
 * The address that opens a dashboard's logs panel on one line: the panel large, a range around the line's time and the
 * line's time as `logline`. It holds no line text and no value: the one who opens it reads the lines again with their own
 * rights and finds the line by its time.
 */
export function lineAddress(base: { origin: string; pathname: string; search: string }, panel: string, ts: string): string | null {
  const ms = Date.parse(ts)
  if (!Number.isFinite(ms)) return null
  const p = new URLSearchParams(base.search)
  p.set('viewPanel', panel)
  p.set('from', String(ms - LINE_LINK_SPAN_MS))
  p.set('to', String(ms + LINE_LINK_SPAN_MS))
  p.set('logline', ts)
  p.delete('refresh')
  return `${base.origin}${base.pathname}?${p.toString()}`
}

/** Where J and K move from `at` (none yet: the first or the last), kept inside the list. */
export function stepLine(at: number | null, key: 'j' | 'k', count: number): number | null {
  if (count === 0) return null
  if (at === null) return key === 'j' ? 0 : count - 1
  return Math.max(0, Math.min(count - 1, at + (key === 'j' ? 1 : -1)))
}

/** The rows from `a` to `b` (either order), kept inside the list. */
export function rangeOf(a: number, b: number, count: number): number[] {
  const lo = Math.max(0, Math.min(a, b))
  const hi = Math.min(count - 1, Math.max(a, b))
  return Array.from({ length: Math.max(0, hi - lo + 1) }, (_, k) => lo + k)
}

/** The text copied for chosen rows, one per line in list order: the time, the labels and the line, with no colour codes. */
export function copiedLines(rows: { ts: string; namespace?: string; pod?: string; container?: string; line: string }[], chosen: ReadonlySet<number>): string {
  return [...chosen]
    .filter((i) => i >= 0 && i < rows.length)
    .sort((a, b) => a - b)
    .map((i) => {
      const r = rows[i]
      const labels = [r.namespace, r.pod, r.container].filter(Boolean).join('/')
      return [r.ts, labels, stripAnsi(r.line)].filter(Boolean).join(' ')
    })
    .join('\n')
}

/** The places of the lines whose text holds `query` (any case, colour codes not counted); none for an empty query. */
export function findLines(lines: { line: string }[], query: string): number[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  const out: number[] = []
  lines.forEach((l, i) => {
    if (stripAnsi(l.line).toLowerCase().includes(q)) out.push(i)
  })
  return out
}

/** The match after (1) or before (-1) the place `from`, wrapping round the ends; the first or last match where `from` is none. */
export function stepMatch(matches: number[], from: number | null, step: 1 | -1): number | null {
  if (matches.length === 0) return null
  if (from === null) return step === 1 ? matches[0] : matches[matches.length - 1]
  if (step === 1) return matches.find((m) => m > from) ?? matches[0]
  for (let k = matches.length - 1; k >= 0; k--) if (matches[k] < from) return matches[k]
  return matches[matches.length - 1]
}
