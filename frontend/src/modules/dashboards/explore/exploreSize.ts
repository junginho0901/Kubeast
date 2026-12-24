// What an Explore read of the metrics store is expected to bring, said under Run before it is made (8-8). It uses only what the
// page holds: the range, the points a run asks for, and the step and series of the run already made. No query is sent to know it.

import { readSize, wholeReadSamples, withStoreSamples, type ReadSize } from '../queryOptions'

export interface ExploreSizeInput {
  // the seconds of the range the next run reads; none when the range does not resolve
  rangeSec?: number
  // the most points a run asks of a series
  maxPoints: number
  // the run already on screen: its range, step, kind of read and the series of its answer
  // samples: what the store said it read (stats=all); null or none when it said none, and the size stays the estimate
  ran?: { rangeSec: number; stepSec?: number; instant: boolean; series?: number; samples?: number | null }
}

interface RunShown { fromMs: number; toMs: number }
interface RequestShown { kind: string; refId: string; step?: number; instant?: boolean }
interface ResultShown { frames: unknown[]; moreSeries?: number; costs?: Array<{ refId: string; samples?: number | null; askedPoints?: number; wholePoints?: number }> }

/**
 * What the Explore page gives the size line: the run on screen (its range, the step and kind of its metrics request, the series of
 * its answer and the samples the store said it read for the whole range) and the range and width of the next run. Nothing for a
 * query of another store or an empty box.
 */
export function exploreSizeOf(i: { store: string; draft: string; nextRange: RunShown | null; resultWidth: number; ran: RunShown | null | undefined; requests: readonly RequestShown[]; result: ResultShown | null | undefined }): ReadSize | null {
  if (i.store !== 'prometheus' || i.draft.trim() === '') return null
  const sent = i.requests.find((r) => r.kind === 'prometheus')
  return exploreSize({
    rangeSec: i.nextRange ? Math.round((i.nextRange.toMs - i.nextRange.fromMs) / 1000) : undefined,
    maxPoints: i.resultWidth || 1000,
    ran: i.ran && sent
      ? {
        rangeSec: Math.round((i.ran.toMs - i.ran.fromMs) / 1000),
        stepSec: sent.step,
        instant: sent.instant === true,
        series: i.result ? i.result.frames.length + (i.result.moreSeries ?? 0) : undefined,
        samples: wholeReadSamples(i.result?.costs?.find((c) => c.refId === sent.refId)),
      }
      : undefined,
  })
}

/** The size line of Explore's Run: the run on screen's own step and series when there is one, else the points the next run may ask. */
export function exploreSize(i: ExploreSizeInput): ReadSize | null {
  if (i.ran && (i.ran.instant || i.ran.stepSec)) return withStoreSamples(readSize({ rangeSec: i.ran.rangeSec, stepSec: i.ran.stepSec, instant: i.ran.instant, series: i.ran.series }), i.ran.instant ? undefined : i.ran.samples)
  if (!(i.rangeSec && i.rangeSec > 0) || i.maxPoints < 1) return null
  return { points: i.maxPoints, heavy: false }
}
