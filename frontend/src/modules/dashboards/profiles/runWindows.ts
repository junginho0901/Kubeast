import { resolveRange } from '../timeRange'

export interface RunWindow { fromMs: number; toMs: number }

export interface RunInput {
  range: { from: string; to: string }
  tz: string
  compare: boolean
  bFrom: string
  bTo: string
}

/**
 * The windows one Run reads, worked out from the clock at the press: a range that names now (`now-1h`) is the hour before
 * this press, not before the screen was opened, and the second range of a comparison is read at the same moment.
 * `a` is null for a range that is no range; `b` is null without a comparison or for a second range that is no range, and
 * `bBad` tells the two apart: only a press that asked for a comparison can have found its second range wrong.
 */
export function runWindows(input: RunInput, nowMs: number): { a: RunWindow | null; b: RunWindow | null; bBad: boolean } {
  const ra = resolveRange(input.range, nowMs, input.tz)
  const rb = input.compare ? resolveRange({ from: input.bFrom, to: input.bTo }, nowMs, input.tz) : null
  return {
    a: ra ? { fromMs: ra.fromMs, toMs: ra.toMs } : null,
    b: rb ? { fromMs: rb.fromMs, toMs: rb.toMs } : null,
    bBad: input.compare && !rb,
  }
}
