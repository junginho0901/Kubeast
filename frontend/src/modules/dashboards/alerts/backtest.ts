// The past try of a drafted alert rule: its firing condition asked once over a range that has gone by, and the times the
// rule would have fired counted from the one answer. One read per press (S10 load 2): no read follows an edit of the
// form, none repeats while the form is typed in, and the answer is the store's own, which reads no more than the range asks.

import { queryApi } from '../api'
import { dashboardQueries } from '../queries'
import { alertExpr, noDataExpr, problems, type Op, type RuleInput } from './ruleDraft'

/** The ranges a try may ask, in seconds: an hour to a week. The longest is also what the server's own range cap allows. */
export const BACKTEST_RANGES = [3600, 6 * 3600, 86_400, 7 * 86_400] as const
/** Points a range answer is asked to hold per series, so a week is no heavier to read than an hour. */
const POINTS = 1000
const MIN_STEP = 15
/** Episodes listed; the count is of all of them. */
export const EPISODES_SHOWN = 20
const ORIGIN = 'other/none'

export interface Episode {
  // the series' labels, as the store named them
  labels: Record<string, string>
  // Unix seconds of the first and the last point where the condition held
  from: number
  to: number
}

export interface Backtest {
  // the range and the step the one read was asked for, in seconds
  rangeSeconds: number
  stepSeconds: number
  // series that held the condition at all, and series the store left out past what it keeps
  seriesBreaching: number
  moreSeries: number
  // times the rule would have fired: runs of points as long as `for` (to the step's precision)
  fired: number
  // runs shorter than `for` that the point spacing cannot tell from a run that lasted it: the rule may have fired there
  unclear: number
  longestSeconds: number
  episodes: Episode[]
  ms: number
  // set only for a try of a rule with the no-data rule on: the time absent() of the query held (no series for it), and how many such gaps lasted as long as `for`
  noData?: { seconds: number; fired: number }
}

export type BacktestAnswer = { kind: 'ok'; result: Backtest } | { kind: 'unavailable' } | { kind: 'invalid' }

/** The step a range is read at: about POINTS points, never finer than MIN_STEP. */
export const stepOf = (rangeSeconds: number): number => Math.max(MIN_STEP, Math.ceil(rangeSeconds / POINTS))

interface Series {
  metric?: Record<string, string>
  points?: { t: number; v: number | null }[]
}

const PASSES: Record<Op, (v: number, x: number) => boolean> = { '>': (v, x) => v > x, '>=': (v, x) => v >= x, '<': (v, x) => v < x, '<=': (v, x) => v <= x }

/**
 * The no-data time of an answer to absent(expression), the very query the drafted rule holds: a point (value 1) is a step where the store has
 * no series for the expression at all. A point the server left out for being NaN (errors / requests while no request came) is a step absent()
 * does not see as missing, so it is no no-data here either, as for the rule.
 */
export function noDataFromAbsent(results: readonly Series[], o: { stepSeconds: number; forSeconds: number }): { seconds: number; fired: number } {
  const times = [...new Set(results.flatMap((s) => (s.points ?? []).filter((p) => typeof p.v === 'number' && Number.isFinite(p.v) && p.v > 0).map((p) => p.t)))].sort((a, b) => a - b)
  if (times.length === 0) return { seconds: 0, fired: 0 }
  let fired = 0
  let from = times[0]
  let prev = times[0]
  for (const t of [...times.slice(1), Infinity]) {
    if (t - prev > o.stepSeconds * 1.5) {
      if (prev - from >= o.forSeconds) fired++
      from = t
    }
    prev = t
  }
  return { seconds: times.length * o.stepSeconds, fired }
}

/**
 * The firing runs of an answer to the alert's own expression (which holds a point only where the condition does, or with `condition` the query's own points, kept where it holds): a run
 * is points no more than one and a half steps apart, and it fires once it has lasted `forSeconds`.
 */
export function summarize(results: readonly Series[], o: { rangeSeconds: number; stepSeconds: number; forSeconds: number; more: number; ms: number; condition?: { op: Op; threshold: number }; absent?: readonly Series[] }): Backtest {
  const episodes: Episode[] = []
  let fired = 0
  let unclear = 0
  let longest = 0
  let breaching = 0
  for (const s of results) {
    const read = (s.points ?? []).filter((p) => typeof p.v === 'number' && Number.isFinite(p.v))
    const times = read.filter((p) => !o.condition || PASSES[o.condition.op](p.v as number, o.condition.threshold)).map((p) => p.t).sort((a, b) => a - b)
    if (times.length === 0) continue
    breaching++
    let from = times[0]
    let prev = times[0]
    const close = () => {
      const lasted = prev - from
      longest = Math.max(longest, lasted)
      if (lasted >= o.forSeconds) {
        fired++
        episodes.push({ labels: s.metric ?? {}, from, to: prev })
      } else if (lasted + o.stepSeconds >= o.forSeconds) unclear++
    }
    for (const t of times.slice(1)) {
      if (t - prev > o.stepSeconds * 1.5) {
        close()
        from = t
      }
      prev = t
    }
    close()
  }
  episodes.sort((a, b) => a.from - b.from)
  const noData = o.absent ? { noData: noDataFromAbsent(o.absent, { stepSeconds: o.stepSeconds, forSeconds: o.forSeconds }) } : {}
  return { rangeSeconds: o.rangeSeconds, stepSeconds: o.stepSeconds, seriesBreaching: breaching, moreSeries: o.more, fired, unclear, longestSeconds: longest, episodes: episodes.slice(0, EPISODES_SHOWN), ms: o.ms, ...noData }
}

/** The one read: the form's firing condition over the last `rangeSeconds`, as the person. Nothing is read for an input a draft cannot be written from. */
export async function runBacktest(i: RuleInput, o: { cluster: string; rangeSeconds: number; now: number; signal?: AbortSignal }): Promise<BacktestAnswer> {
  if (problems(i).length > 0 || !BACKTEST_RANGES.includes(o.rangeSeconds as (typeof BACKTEST_RANGES)[number])) return { kind: 'invalid' }
  const step = stepOf(o.rangeSeconds)
  const end = Math.floor(o.now / 1000)
  const start = end - o.rangeSeconds
  // with the no-data rule on, the one read is the query itself: the condition is applied to its points here, and the points' absence is the no-data time
  const asked = i.noData ? i.expr.trim() : alertExpr(i)
  const { value: answer, ms } = await dashboardQueries.runMeasured(() => queryApi.range(o.cluster, asked, start, end, step, o.signal, ORIGIN))
  if (!answer.available) return { kind: 'unavailable' }
  const condition = i.noData ? { condition: { op: i.op, threshold: i.threshold ?? 0 } } : {}
  // the no-data rule is absent() of the query, so the gaps are asked of absent() itself, in a read of its own (made only with the rule on)
  let absent: Series[] | undefined
  if (i.noData) {
    const { value: gone } = await dashboardQueries.runMeasured(() => queryApi.range(o.cluster, noDataExpr(i.expr), start, end, step, o.signal, ORIGIN))
    if (!gone.available) return { kind: 'unavailable' }
    absent = gone.results ?? []
  }
  return { kind: 'ok', result: summarize(answer.results ?? [], { rangeSeconds: o.rangeSeconds, stepSeconds: step, forSeconds: i.forSeconds, more: answer.more ?? 0, ms, ...condition, ...(absent ? { absent } : {}) }) }
}

/** The one read for a rule as it is written: its expression holds points only where it fires. */
export async function runExprBacktest(expr: string, forSeconds: number, o: { cluster: string; rangeSeconds: number; now: number; signal?: AbortSignal }): Promise<BacktestAnswer> {
  const step = stepOf(o.rangeSeconds)
  const end = Math.floor(o.now / 1000)
  const { value: answer, ms } = await dashboardQueries.runMeasured(() => queryApi.range(o.cluster, expr, end - o.rangeSeconds, end, step, o.signal, ORIGIN))
  if (!answer.available) return { kind: 'unavailable' }
  return { kind: 'ok', result: summarize(answer.results ?? [], { rangeSeconds: o.rangeSeconds, stepSeconds: step, forSeconds, more: answer.more ?? 0, ms }) }
}
