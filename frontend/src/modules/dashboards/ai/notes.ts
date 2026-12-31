// The notes the one-button AI helps send (askNote.ts), each made by code from what the screen already holds: the query's
// steps, a log line, the log patterns, the difference of two traces, the notes of the time axis, one read's cost, a query
// a rule is drafted for. Names, counts and numbers; the server masks every text again before the model reads it.

import { jsonFields, labelFields, markSources, sourcesOf, type LineField } from '../logview/drawer'
import { levelGroup, type LineLevel } from '../logview/levels'
import type { LogSearchLine } from '@/services/api/types'
import type { AnnotationMark } from '../annotations'
import type { LogPattern } from '../logview/patterns'
import type { LogLevel } from '../panels/logLines'
import { HEAVY_MS, HEAVY_POINTS, type ReadCost } from '../readCost'
import { ruleName } from '../recordingRule'
import type { TraceDiff } from '../traces/diff/traceDiff'
import { noteText, type Note } from './noteRequest'

/** 2-4 · 8-9: the query as the builder renders it and the steps its Explain list says, with the operators' warnings. */
export function explainMoreNote(i: { query: string; steps: { key: string; params?: Record<string, unknown>; group?: { key: string; labels: string } }[]; metricKind?: string; warnings?: string[] }): Note {
  return {
    query: noteText(i.query),
    steps: i.steps.slice(0, 20).map((s) => ({
      step: s.key,
      ...Object.fromEntries(Object.entries(s.params ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 200) : v])),
      ...(s.group ? { [s.group.key]: s.group.labels.slice(0, 200) } : {}),
    })),
    ...(i.metricKind ? { metric_kind: i.metricKind } : {}),
    ...(i.warnings && i.warnings.length > 0 ? { warnings: i.warnings.slice(0, 8) } : {}),
  }
}

/**
 * The note of a line of the log screen: it keeps the three levels and the fields the drawer always listed, so the line's
 * stream labels and other fields do not go to the AI.
 */
export function screenLineNote(line: LogSearchLine, level: LineLevel): Note {
  const group = levelGroup(level)
  return logLineNote(line, group, markSources([...labelFields(line, group), ...jsonFields(line.line)], sourcesOf(line)))
}

/** 4-10 · 9-5 · 9-25: one log line and the fields the log screen shows for it; the line is what is on the screen. */
export function logLineNote(line: LogSearchLine, level: LogLevel, fields: readonly LineField[]): Note {
  return {
    line: noteText(line.line),
    level,
    time: line.ts,
    source: { namespace: line.namespace, pod: line.pod, container: line.container, ...(line.service ? { service: line.service } : {}) },
    fields: fields.slice(0, 30).map((f) => ({ name: f.name.slice(0, 80), value: f.value.slice(0, 200) })),
  }
}

export const PATTERNS_TOLD = 25

/** 9-6: the patterns of the window, most frequent first, with each one's share of the counted lines. */
export function patternsNote(patterns: readonly LogPattern[], range: { start: string; end: string }, truncated: boolean): Note {
  const counted = patterns.reduce((n, p) => n + p.count, 0)
  return {
    range,
    patterns_total: patterns.length,
    lines_counted: counted,
    patterns: [...patterns].sort((a, b) => b.count - a.count).slice(0, PATTERNS_TOLD).map((p) => ({
      pattern: p.pattern.slice(0, 240), count: p.count, share_percent: counted > 0 ? Math.round((p.count / counted) * 1000) / 10 : 0,
      first: p.first, last: p.last, ...(p.level ? { level: p.level } : {}),
    })),
    ...(truncated ? { cut: true } : {}),
  }
}

export const DIFF_ROWS_TOLD = 20

/** 9-13: what differs between two traces, worked out by traceDiff: totals of each trace and the rows that changed most. */
export function traceDiffNote(diff: TraceDiff): Note {
  const moved = diff.rows.filter((r) => r.state !== 'same')
  const biggest = [...moved].sort((a, b) => Math.abs(b.deltaMs) - Math.abs(a.deltaMs)).slice(0, DIFF_ROWS_TOLD)
  return {
    a: { spans: diff.a.spans, services: diff.a.services.slice(0, 20), duration_ms: diff.a.durationMs, errors: diff.a.errors },
    b: { spans: diff.b.spans, services: diff.b.services.slice(0, 20), duration_ms: diff.b.durationMs, errors: diff.b.errors },
    only_a: diff.onlyA,
    only_b: diff.onlyB,
    changed_rows: moved.length,
    rows: biggest.map((r) => ({ service: r.service, name: r.name.slice(0, 120), state: r.state, delta_ms: Math.round(r.deltaMs * 10) / 10, count_a: r.countA, count_b: r.countB })),
  }
}

export const MARKS_TOLD = 30

// past the limit, the Grafana annotations give way first to the events, rollouts and notes; in time order either way
function told(inside: AnnotationMark[]): AnnotationMark[] {
  if (inside.length <= MARKS_TOLD) return inside
  return [...inside].sort((a, b) => Number(a.kind === 'grafana') - Number(b.kind === 'grafana')).slice(0, MARKS_TOLD).sort((a, b) => a.t - b.t)
}

/** 10-1: the marks of the dashboard's time axis (events, rollouts, notes) in the range: when, which kind and the text of each. */
export function annotationNote(marks: readonly AnnotationMark[], range: { fromMs: number; toMs: number }): Note {
  const inside = marks.filter((m) => m.t * 1000 >= range.fromMs && m.t * 1000 <= range.toMs).sort((a, b) => a.t - b.t)
  return {
    range: { from: new Date(range.fromMs).toISOString(), to: new Date(range.toMs).toISOString() },
    marks_total: inside.length,
    marks: told(inside).map((m) => ({ time: new Date(m.t * 1000).toISOString(), kind: m.kind, text: m.text.slice(0, 160) })),
  }
}

/** 2-11 · 5-8: one query's read as the code measured it, with the limits the console calls heavy. */
export function costNote(i: { cost?: ReadCost; expr: string; stepSeconds?: number; rangeSeconds?: number; minStep?: string; maxDataPoints?: number }): Note {
  const c = i.cost
  return {
    query: noteText(i.expr, 600),
    ...(i.stepSeconds ? { step_seconds: i.stepSeconds } : {}),
    ...(i.rangeSeconds ? { range_seconds: i.rangeSeconds } : {}),
    ...(i.minStep ? { min_step: i.minStep } : {}),
    ...(i.maxDataPoints ? { max_data_points: i.maxDataPoints } : {}),
    ...(c ? {
      took_ms: c.ms, points: c.points, series: c.series,
      ...(c.samples !== undefined ? { samples_read: c.samples } : {}),
      ...(c.askedPoints !== undefined ? { points_asked: c.askedPoints, points_whole: c.wholePoints } : {}),
    } : {}),
    heavy_after_ms: HEAVY_MS,
    heavy_after_points: HEAVY_POINTS,
  }
}

/** The longest query the rule draft is asked for: the file is read against the whole query, which the note holds whole up to here. */
export const RULE_EXPR_MAX = 2000

/**
 * 8-5: the query and the name the screen drafts for it, the query once (the screen's own file is not sent too); the model
 * writes the file, the screen reads it against the query (ruleDraftProblem), the person reads it and applies it.
 */
export function recordingNote(expr: string): Note {
  return { query: expr.slice(0, RULE_EXPR_MAX), rule_name: ruleName(expr), group: 'kubeast.recording', interval: '1m', namespace: 'monitoring' }
}
