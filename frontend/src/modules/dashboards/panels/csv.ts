// A panel's answer as CSV, for the panel menu's CSV: what the panel read, series by series (a time column and a column
// each) or a logs panel's lines, exactly as read — no value is made or changed here. A text cell that starts as a
// spreadsheet formula (= + - @ or a tab) gets a quote in front, so a label or a log line opens as text.

import { csvLine } from '@/utils/csv'
import { alignFrames, type Frame } from '../queries'
import { stripAnsi } from '../logview/ansi'
import type { PanelResult } from './common'
import type { TableColumn, TableRow } from './table'

// the cell and the row are shared with the other screens that write a CSV (utils/csv.ts)
export { cell, csvName } from '@/utils/csv'
const line = csvLine

/** The series' column heading: its name, with its labels when the name does not hold them. */
function heading(f: Frame): string {
  const base = f.name || f.refId
  const labels = Object.entries(f.labels ?? {}).map(([k, v]) => `${k}="${v}"`).join(',')
  return labels && !base.includes('{') ? `${base}{${labels}}` : base
}

/** Column headings that differ: a name that comes again gets " (2)", " (3)" after it (and "time" is taken by the time column), so a spreadsheet's columns can be told apart. */
export function uniqueHeadings(names: string[], refIds: string[] = []): string[] {
  const seen = new Set<string>(['time'])
  // a name that comes from more than one query is written with its query first ("A: up"), as a spreadsheet of several queries is read
  const count = new Map<string, Set<string>>()
  names.forEach((n, i) => count.set(n, (count.get(n) ?? new Set<string>()).add(refIds[i] ?? '')))
  return names.map((base, i) => {
    const name = (count.get(base)?.size ?? 0) > 1 && refIds[i] ? `${refIds[i]}: ${base}` : base
    let out = name
    for (let n = 2; seen.has(out); n++) out = `${name} (${n})`
    seen.add(out)
    return out
  })
}

/** The result as CSV text, or null when it holds nothing to write. */
export function csvOf(result: PanelResult | null | undefined): string | null {
  if (!result) return null
  if (result.frames.length > 0) {
    const { times, series } = alignFrames(result.frames)
    const rows = times.map((t, i) => line([new Date(t * 1000).toISOString(), ...series.map((s) => s[i])]))
    return [line(['time', ...uniqueHeadings(result.frames.map(heading), result.frames.map((f) => f.refId))]), ...rows].join('\r\n') + '\r\n'
  }
  if (result.logs.length > 0) {
    const rows = result.logs.map((l) => line([l.ts, l.namespace, l.pod, l.container, stripAnsi(l.line)]))
    return [line(['time', 'namespace', 'pod', 'container', 'line']), ...rows].join('\r\n') + '\r\n'
  }
  return null
}

/**
 * The table as it is shown, as CSV: the visible columns in order, every row given (all pages), the header the shown name and a number column's unit
 * after it. A number cell is the number itself unless its shown text is not the plain display of it (a value mapping, an override), which stays the shown text.
 * `plain` says what a number column shows for a number when nothing maps it; a column that is `shown` (a date, a duration
 * or a clock unit) keeps the shown text, and its header no unit.
 */
export function csvOfTable(columns: readonly TableColumn[], rows: readonly TableRow[], info: (c: TableColumn) => { unit?: string; shown?: boolean; plain?: (n: number) => string } = () => ({})): string {
  const infos = columns.map((c) => (c.numeric ? info(c) : {}))
  const seen = new Set<string>()
  const heads = columns.map((c, i) => {
    const u = infos[i].shown ? undefined : infos[i].unit
    const base = `${c.config?.title ?? c.label}${c.numeric && u && u !== 'none' ? ` (${u})` : ''}`
    let out = base
    for (let n = 2; seen.has(out); n++) out = `${base} (${n})`
    seen.add(out)
    return out
  })
  const body = rows.map((r) => line(columns.map((c, i) => {
    const text = r.cells[c.key] ?? ''
    const n = r.numbers[c.key]
    if (c.numeric && n !== null && n !== undefined && Number.isFinite(n) && !infos[i].shown && infos[i].plain?.(n) === text) return n
    return text
  })))
  return [line(heads), ...body].join('\r\n') + '\r\n'
}
