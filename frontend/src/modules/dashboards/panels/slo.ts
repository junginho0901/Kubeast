// What counts as an error, in one place, and the service level objective worked out from it. The SLO panel and the node
// graph (its lines and boxes) both ask errorsOf for the failed calls, so a code a target is expected to answer with (a 503
// from a gateway that sheds load on purpose, say) is not an error in either. Nothing here reads anything: every number is the
// answer's, and the settings (the expected codes, the objective) are the panel's own options.

import type { Frame } from '../queries'
import { optionsOf } from './common'
import type { Panel } from '../model'

/** The codes each target answers with as a matter of course: a target's name (or * for every target) to codes ("404") or whole classes ("4xx"). */
export type Expected = Record<string, string[]>

// The default rule of what fails, in one place: an answer code of 500 to 599, but for the codes (or classes) a target is expected to answer with. Other codes (4xx too) count as succeeded.
export const ERROR_FROM = 500
export const ERROR_TO = 599

const CODE_RE = /^[1-5]xx$|^[1-5]\d\d$/

const norm = (c: string): string => c.trim().toLowerCase()

/** The expected codes as the options give them: a target to a list of codes, anything else left out. */
export function parseExpected(v: unknown): Expected {
  const out: Expected = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [target, codes] of Object.entries(v as Record<string, unknown>)) {
    const name = target.trim()
    if (!name || !Array.isArray(codes)) continue
    const list = [...new Set(codes.filter((c): c is string | number => typeof c === 'string' || typeof c === 'number').map((c) => norm(String(c))).filter((c) => CODE_RE.test(c)))]
    if (list.length > 0) out[name] = list
  }
  return out
}

/** The codes expected of one target: those named for it and those named for every target (*). */
export function expectedFor(expected: Expected, target: string): string[] {
  return [...new Set([...(expected['*'] ?? []), ...(expected[target] ?? [])])]
}

/**
 * Whether an answer's code is an error: 500 to 599, or a word that is not a success, unless the code is one the target is
 * expected to answer with (the code itself, or its class like 4xx). A code outside 500-599 (4xx too) and ok or success are never errors.
 */
export function isErrorCode(code: string, expected: readonly string[] = []): boolean {
  const c = norm(code)
  if (c === '') return false
  const n = /^\d{3}$/.test(c) ? Number(c) : NaN
  if (!Number.isNaN(n)) {
    if (n < ERROR_FROM || n > ERROR_TO) return false
    return !expected.includes(c) && !expected.includes(`${c[0]}xx`)
  }
  if (c === 'ok' || c === 'success') return false
  return !expected.includes(c)
}

/** The failed calls of calls counted by code: the sum of those whose code is an error for this target. The one place that says which calls failed. */
export function errorsOf(byCode: Record<string, number>, expected: readonly string[] = []): number {
  let sum = 0
  for (const [code, n] of Object.entries(byCode)) if (Number.isFinite(n) && n > 0 && isErrorCode(code, expected)) sum += n
  return sum
}

export const SLO_OBJECTIVE_DEFAULT = 99.9
export const SLO_QUERY_TOTAL = 'A'
export const SLO_QUERY_ERRORS = 'B'
// the labels a series names its code by, tried in this order
export const SLO_CODE_LABELS = ['code', 'status', 'status_code', 'http_status_code', 'response_code'] as const

export interface SloOptions {
  // the share of calls that should succeed, in percent (50 to 99.999)
  objective: number
  // the target whose expected codes apply
  service: string
  expected: Expected
}

export function sloOptions(panel: Panel): SloOptions {
  const o = optionsOf(panel)
  const objective = typeof o.objective === 'number' && Number.isFinite(o.objective) && o.objective >= 50 && o.objective <= 99.999 ? o.objective : SLO_OBJECTIVE_DEFAULT
  return { objective, service: typeof o.service === 'string' ? o.service.trim() : '', expected: parseExpected(o.expected) }
}

export type SloState = 'ok' | 'warn' | 'crit' | 'no_data'

export interface SloResult {
  state: SloState
  total: number
  errors: number
  // the share of calls that succeeded, in percent
  availability: number | null
  // the share of the error budget left (1 = untouched, 0 = used up, below 0 = overspent)
  remaining: number | null
  // how many times faster than the objective allows the budget is spent (1 = exactly on it)
  burn: number | null
  // the budget left after each step, for a line under the figure
  points: { t: number; remaining: number }[]
}

const sum = (f: Frame): number => f.values.reduce<number>((a, v) => a + (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0), 0)

export const codeOf = (f: Frame): string | undefined => {
  for (const l of SLO_CODE_LABELS) if (f.labels[l] !== undefined) return f.labels[l]
  return undefined
}

/** The calls of the error query by code: a series without a code is all errors (the query chose them). */
export function byCode(frames: Frame[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of frames) {
    const c = codeOf(f) ?? '500'
    out[c] = (out[c] ?? 0) + sum(f)
  }
  return out
}

/**
 * The objective over the range read: query A is the calls, query B the failed ones (by code if the series carry one), both
 * as rates or counts per step. The error budget is what the objective allows (1 - objective of the calls); a share of it
 * left below 25% warns and below 0 is critical.
 */
export function sloOf(frames: Frame[], o: SloOptions): SloResult {
  const total = frames.filter((f) => f.refId === SLO_QUERY_TOTAL)
  const failed = frames.filter((f) => f.refId === SLO_QUERY_ERRORS)
  const calls = total.reduce((a, f) => a + sum(f), 0)
  const rule = expectedFor(o.expected, o.service)
  const errors = errorsOf(byCode(failed), rule)
  // a verdict needs both the calls and the failed ones read: with either query missing, hidden or empty it is not judged, never "all well"
  if (total.length === 0 || failed.length === 0 || calls <= 0) return { state: 'no_data', total: calls, errors, availability: null, remaining: null, burn: null, points: [] }
  const allowed = 1 - o.objective / 100
  const remaining = 1 - errors / calls / allowed
  const burn = errors / calls / allowed
  const state: SloState = remaining < 0 ? 'crit' : remaining < 0.25 ? 'warn' : 'ok'
  // budget left after each step: the steps of query A, the errors of the same moment from query B
  const at = new Map<number, number>()
  for (const f of failed) {
    const ok = isErrorCode(codeOf(f) ?? '500', rule)
    if (!ok) continue
    f.times.forEach((t, i) => at.set(t, (at.get(t) ?? 0) + Math.max(0, f.values[i] ?? 0)))
  }
  const steps = new Map<number, number>()
  for (const f of total) f.times.forEach((t, i) => steps.set(t, (steps.get(t) ?? 0) + Math.max(0, f.values[i] ?? 0)))
  let calledSoFar = 0
  let failedSoFar = 0
  const points = [...steps.keys()].sort((a, b) => a - b).map((t) => {
    calledSoFar += steps.get(t) ?? 0
    failedSoFar += at.get(t) ?? 0
    return { t, remaining: calledSoFar > 0 ? 1 - failedSoFar / calledSoFar / allowed : 1 }
  })
  return { state, total: calls, errors, availability: (1 - errors / calls) * 100, remaining, burn, points }
}
