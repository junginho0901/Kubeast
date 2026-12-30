// What the line drawer shows of one line: its overview (time, level, where it came from), its fields (the labels, and the
// keys of a JSON line) and its JSON written out. Each field can keep or drop the lines that carry its value, or be
// copied. All of it is the browser's work on the line already held; opening the drawer reads nothing.

import type { LogFieldSource, LogFieldSources, LogSearchLine } from '@/services/api/types'
import type { LogLevel } from '../panels/logLines'
import type { LineLevel } from './levels'
import { prettyLine } from '../panels/logLines'
import type { Field } from './facets'

export interface LineField {
  // where Loki got the field, when the read said (LogSearchLine.fields)
  source?: LogFieldSource
  // what a pick of this field filters on, none where a field cannot be picked (the time)
  field?: Field
  name: string
  value: string
}

export const MAX_FIELDS = 60
export const MAX_FIELD_TEXT = 500
const MAX_DEPTH = 3

const clip = (s: string): string => (s.length > MAX_FIELD_TEXT ? `${s.slice(0, MAX_FIELD_TEXT)}…` : s)

/** The labels a line came with, then its level. Only what the line has. */
export function labelFields(line: LogSearchLine, level: LineLevel | LogLevel): LineField[] {
  const out: LineField[] = []
  const add = (field: Field, name: string, value: string | undefined) => {
    if (value) out.push({ field, name, value })
  }
  add('namespace', 'namespace', line.namespace)
  add('pod', 'pod', line.pod)
  add('container', 'container', line.container)
  add('service', 'service', line.service)
  if (line.traceId) out.push({ name: 'traceId', value: line.traceId })
  if (level !== 'other') out.push({ field: 'level', name: 'level', value: level })
  return out
}

/**
 * Marks the rows of a line with where Loki got them, from the answer's one source table (LogSearchResult.fieldSources):
 * a fixed row (namespace, pod, container, service, traceId) by its name, a JSON row by its path written the way the
 * parser names a key (every other character `_`) when the parser extracted that key. No table (an older Loki, another
 * store): the rows as they are, no badges.
 */
export function markSources(rows: LineField[], sources: LogFieldSources | undefined): LineField[] {
  if (!sources) return rows
  const parsed = new Set(sources.parsed ?? [])
  return rows.map((r) => {
    const fixed = r.field?.startsWith('json.') ? undefined : sources.rows?.[r.name]
    if (fixed) return { ...r, source: fixed }
    return r.field?.startsWith('json.') && parsed.has(r.name.replace(/[^A-Za-z0-9_]/g, '_')) ? { ...r, source: 'parsed' as const } : r
  })
}

/**
 * The source tables of two windows of one read put together. A window with no table (no line, or no row of its own)
 * does not vote: a row only one of them names keeps that source, a row both name differently is left out, the parsed
 * keys are joined.
 */
export function mergeSources(a: LogFieldSources | undefined, b: LogFieldSources | undefined): LogFieldSources | undefined {
  if (!a || (!a.rows && !a.parsed)) return b
  if (!b || (!b.rows && !b.parsed)) return a
  const rows: Record<string, LogFieldSource> = { ...(a.rows ?? {}) }
  for (const [k, v] of Object.entries(b.rows ?? {})) {
    if (rows[k] === undefined) rows[k] = v
    else if (rows[k] !== v) delete rows[k]
  }
  return { rows, parsed: [...new Set([...(a.parsed ?? []), ...(b.parsed ?? [])])] }
}

// The table of the read a line came from: a panel with several queries has a table for each read, and a line keeps its own.
const tables = new WeakMap<LogSearchLine, LogFieldSources>()

/** Gives the lines of one read that read's source table (none: they have none). */
export function tagSources(lines: LogSearchLine[], table: LogFieldSources | undefined): void {
  if (table) for (const l of lines) tables.set(l, table)
}

export const sourcesOf = (line: LogSearchLine): LogFieldSources | undefined => tables.get(line)

/** Gives the lines of one answer their stream's labels (one object for a stream): the place in `streams` is the answer's own. */
export function attachLabels(lines: LogSearchLine[], streams: Record<string, string>[] | undefined, cut: boolean | undefined): void {
  for (const l of lines) {
    if (l.stream !== undefined) {
      const set = streams?.[l.stream]
      if (set) l.streamLabels = set
      delete l.stream
    }
    if (cut) l.labelsCut = true
  }
}

export interface LabelGroup {
  name: 'streamLabels' | 'metadata' | 'parsed' | 'fields'
  rows: { name: string; value: string; cut: boolean }[]
}

const rowsOf = (entries: [string, string][]): LabelGroup['rows'] =>
  // a value the server cut ends in the mark: it is shown, not copied
  entries.map(([name, value]) => ({ name, value, cut: value.length > MAX_FIELD_TEXT && value.endsWith('…') }))

/** The stream labels and the other fields of a line, the latter split by what the read's source table says of them. */
export function labelGroups(line: LogSearchLine, sources: LogFieldSources | undefined): LabelGroup[] {
  const fields = Object.entries(line.fields ?? {})
  const parsed = new Set(sources?.parsed ?? [])
  const groups: LabelGroup[] = [
    { name: 'streamLabels', rows: rowsOf(Object.entries(line.streamLabels ?? {})) },
    ...(sources
      ? [{ name: 'metadata' as const, rows: rowsOf(fields.filter(([k]) => !parsed.has(k))) }, { name: 'parsed' as const, rows: rowsOf(fields.filter(([k]) => parsed.has(k))) }]
      : [{ name: 'fields' as const, rows: rowsOf(fields) }]),
  ]
  return groups.filter((g) => g.rows.length > 0)
}

/** The keys of a line that is one JSON object, nested ones by a dotted path (to three levels, at most MAX_FIELDS keys); [] for any other line. */
export function jsonFields(line: string): LineField[] {
  const t = line.trim()
  if (!t.startsWith('{') || !t.endsWith('}')) return []
  let root: unknown
  try {
    root = JSON.parse(t)
  } catch {
    return []
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return []
  const out: LineField[] = []
  const walk = (o: Record<string, unknown>, prefix: string, depth: number) => {
    for (const [k, v] of Object.entries(o)) {
      if (out.length >= MAX_FIELDS) return
      const path = prefix ? `${prefix}.${k}` : k
      if (v && typeof v === 'object' && !Array.isArray(v) && depth < MAX_DEPTH) walk(v as Record<string, unknown>, path, depth + 1)
      else if (v !== null && v !== undefined) out.push({ field: `json.${path}`, name: path, value: clip(typeof v === 'object' ? JSON.stringify(v) : String(v)) })
    }
  }
  walk(root as Record<string, unknown>, '', 1)
  return out
}

/** The line as the drawer's JSON view shows it (the indented object), or null for a line that is not one. */
export function jsonText(line: string): string | null {
  const text = prettyLine(line)
  return text === line ? null : text
}

/** A whole line as text for copying: its time, where it came from, then its text. */
export function lineAsText(l: LogSearchLine): string {
  const where = [l.namespace, l.pod, l.container].filter(Boolean).join('/')
  return [l.ts, where, l.line].filter(Boolean).join(' ')
}

/** Where Up and Down move from `at` in the lines the list holds (kept inside it). */
export function stepDrawer(at: number, key: 'ArrowUp' | 'ArrowDown', count: number): number {
  if (count <= 0) return -1
  return Math.max(0, Math.min(count - 1, at + (key === 'ArrowDown' ? 1 : -1)))
}
