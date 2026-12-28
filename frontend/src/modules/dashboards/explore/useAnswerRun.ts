// The one run of a query the AI wrote: the same read as a press of Run, made only where a press would be cheap and safe
// to make unasked. Where it is not, the reason is said and the person presses Run.

import { useCallback, useRef } from 'react'

import { heavyOf } from '../readCost'
import { statusOf } from '../panelState'
import { resolveRange } from '../timeRange'
import type { PanelResult } from '../panels/common'
import type { PanelRequest } from '../queries'
import type { QueryStore } from './completion'
import { exploreSizeOf } from './exploreSize'

export type NotRun = 'picked' | 'held' | 'language' | 'syntax' | 'edited' | 'store' | 'jaeger' | 'hidden' | 'heavy' | 'limit' | 'wider' | 'same'

export interface Range { from: string; to: string }

/** A read that met the store's limit of size, rate or time. */
export function hitReadLimit(error: unknown): boolean {
  if (!error) return false
  const status = statusOf(error)
  const e = error as { code?: string; message?: string }
  return status === 422 || status === 429 || status === 408 || status === 504 || e.code === 'ECONNABORTED' || /timeout|timed out/i.test(e.message ?? '')
}

/** Whether `next` reads a longer time than `now` does. */
export function widerRange(next: Range, now: Range, at: number, zone: string): boolean {
  const a = resolveRange(next, at, zone)
  const b = resolveRange(now, at, zone)
  return !a || !b || a.toMs - a.fromMs > b.toMs - b.fromMs
}

interface Ran { expr: string; store: QueryStore; source: string; cluster: string; namespace: string; from: string; to: string; fromMs: number; toMs: number }

export interface AnswerRunPage<R extends Ran> {
  store: QueryStore
  source: string
  cluster: string
  namespace: string
  range: Range
  zone: string
  visible: boolean
  // why a press of Run would read nothing for this query
  refuses: (query: string) => 'store' | 'jaeger' | null
  ran: R | null
  read: { result: PanelResult | null; error?: unknown }
  requests: readonly PanelRequest[]
  resultWidth: number
  run: (query: string, over: { from?: string; to?: string }) => void
  // the run as it was before, on `range`; a range on screen that is not `left` is the person's and stays
  restore: (ran: R | null, range: Range, left: Range) => void
}

export interface AnswerRan {
  block: NotRun | null
  // the result on screen is of the same range by its words and no longer by its time, and was not read again
  stale?: boolean
}

/** What a range an answer sets asks of the screen: nothing, one read made unasked, or the person's press. */
export type Reread = 'same' | 'read' | 'ask'

const DAY_MS = 86_400_000

/** Whether the range, resolved now, ends a step (at least a minute) past the run on screen. */
function outdated(ran: Ran & { maxDataPoints?: number }, next: { toMs: number }): boolean {
  return Math.abs(next.toMs - ran.toMs) > Math.max(60_000, (ran.toMs - ran.fromMs) / (ran.maxDataPoints || 1000))
}

function costly<R extends Ran>(p: AnswerRunPage<R>, query: string, next: { fromMs: number; toMs: number } | null): 'heavy' | 'limit' | null {
  const size = exploreSizeOf({ store: p.store, draft: query, nextRange: next, resultWidth: p.resultWidth, ran: p.ran, requests: p.requests, result: p.read.result })
  return size?.heavy || heavyOf(p.read.result?.costs).length > 0 ? 'heavy' : p.ran && hitReadLimit(p.read.error) ? 'limit' : null
}

export function judgeRange<R extends Ran>(p: AnswerRunPage<R>, range: Range): Reread {
  const at = Date.now()
  const moved = range.from !== p.range.from || range.to !== p.range.to
  const next = resolveRange(range, at, p.zone)
  if (!moved && (!p.ran || !next || !outdated(p.ran, next))) return 'same'
  if (moved && widerRange(range, p.range, at, p.zone)) return 'ask'
  if (!next || (!moved && next.toMs - next.fromMs > DAY_MS)) return 'ask'
  return p.ran && costly(p, p.ran.expr, next) ? 'ask' : 'read'
}

/** `asked` is what the caller already knows against an unasked run of this query. A query not run changes nothing on screen: its range is applied by the person's own press. */
export function runAnswer<R extends Ran>(p: AnswerRunPage<R>, query: string, answered?: Range, asked?: NotRun): AnswerRan {
  const q = query.trim()
  const range = answered ?? p.range
  const moved = range.from !== p.range.from || range.to !== p.range.to
  const at = Date.now()
  const asRan = !!p.ran && p.ran.expr === q && p.ran.store === p.store && p.ran.source === p.source && p.ran.cluster === p.cluster && p.ran.namespace === p.namespace && p.ran.from === range.from && p.ran.to === range.to
  const next = resolveRange(range, at, p.zone)
  const old = asRan && !!next && outdated(p.ran!, next)
  const stale = old && next!.toMs - next!.fromMs > DAY_MS
  const block: NotRun | null = asked
    ?? p.refuses(q)
    ?? (!p.visible ? 'hidden'
      : asRan && (!old || stale) ? 'same'
        : moved && widerRange(range, p.range, at, p.zone) ? 'wider'
          : costly(p, q, next))
  if (!block) p.run(q, moved ? { from: range.from, to: range.to } : {})
  return old && block ? { block, stale: true } : { block }
}

/** runAnswer on the page as it is when the answer arrives, not as it was at the press; `hold` keeps the run on screen now and gives back the way to it, on the page as it is then. */
export function useAnswerRun<R extends Ran>(page: AnswerRunPage<R>) {
  const now = useRef(page)
  now.current = page
  const run = useCallback((query: string, answered?: Range, asked?: NotRun) => runAnswer(now.current, query, answered, asked), [])
  const hold = useCallback(() => {
    const { ran } = now.current
    return (range: Range, left: Range) => now.current.restore(ran, range, left)
  }, [])
  const judge = useCallback((range: Range) => judgeRange(now.current, range), [])
  return { run, hold, judge }
}
