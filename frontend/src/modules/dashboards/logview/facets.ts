// Level density and facets over the lines a logs panel holds: how many of the lines are errors or warnings, and which
// namespaces, pods, containers and services they come from, each with its count. Picking a value keeps only the lines
// that carry it (or, excluding, only those that do not). All of it is work on lines already held; nothing is read.

import type { LogSearchLine } from '@/services/api/types'
import { levelGroup, type LineLevel } from './levels'

export type LabelField = 'level' | 'namespace' | 'pod' | 'container' | 'service'
export const LABEL_FIELDS: readonly LabelField[] = ['level', 'namespace', 'pod', 'container', 'service']
// a field of a JSON line is named by its path, "json.<path>"
export type Field = LabelField | `json.${string}`

export interface Pick {
  field: Field
  value: string
  mode: 'include' | 'exclude'
  // a level of a pin saved as a group: 'error' holds critical too, 'other' every line that is neither error nor warn
  group?: boolean
}

export interface Facet {
  field: LabelField
  values: { value: string; count: number }[]
  // distinct values past the ones listed
  more: number
}

export const FACET_VALUES = 8

// the three the lines were always counted in, and the others only where a line has them
export type Density = Record<'error' | 'warn' | 'other' | 'total', number> & Partial<Record<LineLevel, number>>

export function densityOf(levels: LineLevel[]): Density {
  const d: Density = { error: 0, warn: 0, other: 0, total: levels.length }
  for (const l of levels) d[l] = (d[l] ?? 0) + 1
  return d
}

const jsonCache = new WeakMap<object, Record<string, unknown> | null>()

function parsed(line: LogSearchLine): Record<string, unknown> | null {
  if (jsonCache.has(line)) return jsonCache.get(line) ?? null
  let v: Record<string, unknown> | null = null
  const t = line.line.trim()
  if (t.startsWith('{') && t.endsWith('}')) {
    try {
      const x = JSON.parse(t) as unknown
      if (x && typeof x === 'object' && !Array.isArray(x)) v = x as Record<string, unknown>
    } catch {
      v = null
    }
  }
  jsonCache.set(line, v)
  return v
}

/** A JSON line's value at a dotted path, as text; undefined where the line is not JSON or has none there. */
export function jsonValue(line: LogSearchLine, path: string): string | undefined {
  let at: unknown = parsed(line)
  for (const key of path.split('.')) {
    if (!at || typeof at !== 'object' || Array.isArray(at) || !Object.prototype.hasOwnProperty.call(at, key)) return undefined
    at = (at as Record<string, unknown>)[key]
  }
  if (at === null || at === undefined) return undefined
  return typeof at === 'object' ? JSON.stringify(at) : String(at)
}

/** What a line carries in a field ('' for none). */
export function valueOf(line: LogSearchLine, level: LineLevel, field: Field): string {
  if (field === 'level') return level
  if (field.startsWith('json.')) return jsonValue(line, field.slice(5)) ?? ''
  return (line[field as 'namespace' | 'pod' | 'container' | 'service'] as string | undefined) ?? ''
}

/** Whether a pinned or picked level is a saved group's, which holds more than the level of that name. */
export const isLevelGroup = (field: Field, value: string): boolean => field === 'level' && (value === 'error' || value === 'other')

/** Whether a line carries what a pick or a pin asks for. */
export function carries(line: LogSearchLine, level: LineLevel, p: { field: Field; value?: string; group?: boolean }): boolean {
  return p.group && p.field === 'level' ? levelGroup(level) === p.value : valueOf(line, level, p.field) === p.value
}

/**
 * The facets to offer: a field only where the lines carry a value in it, and level only where more than one level is
 * there (a field with one value has nothing to choose). Values by count, the most `FACET_VALUES`. With picks made, each
 * field counts the lines the picks of the other fields keep, so a count says how many lines choosing that value would
 * show; a field's own picks do not narrow its own counts (its other values stay to choose).
 */
export function facetsOf(lines: LogSearchLine[], levels: LineLevel[], picks: Pick[] = []): Facet[] {
  const out: Facet[] = []
  for (const field of LABEL_FIELDS) {
    const counts = new Map<string, number>()
    const others = picks.filter((p) => p.field !== field)
    const kept = others.length > 0 ? keptBy(lines, levels, others) : null
    for (const i of kept ?? lines.keys()) {
      const v = valueOf(lines[i], levels[i] ?? 'other', field)
      if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    if (counts.size < 2) continue
    const all = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, count]) => ({ value, count }))
    out.push({ field, values: all.slice(0, FACET_VALUES), more: Math.max(0, all.length - FACET_VALUES) })
  }
  return out
}

/** The indexes of the lines the picks keep: every include of a field is an alternative, every exclude is a must-not. */
export function keptBy(lines: LogSearchLine[], levels: LineLevel[], picks: Pick[]): number[] {
  if (picks.length === 0) return lines.map((_, i) => i)
  const kept: number[] = []
  lines.forEach((l, i) => {
    const lv = levels[i] ?? 'other'
    const byField = new Map<Field, Pick[]>()
    for (const p of picks) if (p.mode === 'include') byField.set(p.field, [...(byField.get(p.field) ?? []), p])
    for (const asked of byField.values()) if (!asked.some((p) => carries(l, lv, p))) return
    for (const p of picks) if (p.mode === 'exclude' && carries(l, lv, p)) return
    kept.push(i)
  })
  return kept
}

/** The picks after asking for `next`: asked again it is taken off; the opposite mode of the same value replaces it. */
export function togglePick(picks: Pick[], next: Pick): Pick[] {
  const same = picks.find((p) => p.field === next.field && p.value === next.value && !p.group === !next.group)
  const rest = picks.filter((p) => p !== same)
  return same && same.mode === next.mode ? rest : [...rest, next]
}
