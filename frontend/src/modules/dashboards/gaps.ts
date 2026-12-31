// Where a series has no data and where it merely has no sample. A store leaves out the steps it has no value for, so a
// hole shows only as two samples further apart than the step: withGaps writes those steps back as empty values, which
// the drawing breaks the line at. joinRows does the opposite on the shared time axis: a series that runs at a longer
// step than another has no sample at the other's times, and its line runs on over them. Only the drawing reads these;
// the legend, the calculations, the tables and the exports keep the frames as they were read.

import type { Frame } from './queries'

// two samples further apart than this many steps have no data between them
export const GAP_STEPS = 1.5
// the most empty values one frame is given; past it a hole keeps one, in its middle
export const FILL_MAX = 11000

// uPlot's aligned data reads undefined as "no sample here" (the line runs on) and null as "no data" (the line breaks)
const NO_SAMPLE = undefined as unknown as null

function smallestGap(f: Frame): number {
  let step = Infinity
  for (let i = 1; i < f.times.length; i++) {
    const d = f.times[i] - f.times[i - 1]
    if (d > 0 && d < step) step = d
  }
  return step
}

const goesBack = (f: Frame): boolean => f.times.some((t, i) => i > 0 && t < f.times[i - 1])

function inTimeOrder(f: Frame): Frame {
  if (!goesBack(f)) return f
  const order = f.times.map((_, i) => i).sort((a, b) => f.times[a] - f.times[b])
  return { ...f, times: order.map((i) => f.times[i]), values: order.map((i) => f.values[i]) }
}

/** Each frame's step in seconds: the one its query ran at, else the smallest gap any series of its query shows; undefined where neither says. */
export function frameSteps(frames: readonly Frame[]): (number | undefined)[] {
  const byQuery = new Map<string, number>()
  for (const f of frames) {
    const d = smallestGap(f)
    if (Number.isFinite(d)) byQuery.set(f.refId, Math.min(d, byQuery.get(f.refId) ?? Infinity))
  }
  // in a frame whose times go back (rows sorted by value or backwards) two rows apart say nothing: only its own step does
  return frames.map((f) => (goesBack(f) ? f.step : f.step ?? byQuery.get(f.refId)))
}

/** The frames with an empty value at every step a series has no data for; a frame with no hole is the same object. */
// `limits` are the holes (seconds), frame by frame, past which the line breaks whatever the step is (Disconnect values).
export function withGaps(frames: Frame[], limits: readonly (number | undefined)[] = []): Frame[] {
  const steps = frameSteps(frames)
  return frames.map((given, k) => {
    const step = steps[k]
    if (!step || given.timeless || given.number || given.histograms) return given
    // rows sorted by a value or backwards are put in time order to find the holes; with none, they stay as they are
    const f = inTimeOrder(given)
    const limit = limits[k]
    const broken = (t: number, before: number) => t - before > step * GAP_STEPS || (limit !== undefined && t - before > limit)
    if (!f.times.some((t, i) => i > 0 && broken(t, f.times[i - 1]))) return given
    const times: number[] = []
    const values: (number | null)[] = []
    let left = FILL_MAX
    f.times.forEach((t, i) => {
      const before = f.times[i - 1]
      if (i > 0 && broken(t, before)) {
        const count = Math.ceil((t - before) / step - 0.5) - 1
        if (count > left || count < 1) {
          times.push((before + t) / 2)
          values.push(null)
        } else {
          for (let n = 1; n <= count; n++) {
            times.push(before + n * step)
            values.push(null)
          }
          left -= count
        }
      }
      times.push(t)
      values.push(f.values[i])
    })
    return { ...f, times, values }
  })
}

/**
 * The rows of the shared time axis as they are drawn: between two samples of one series that are no further apart than a
 * gap, the other series' times are no sample of it (the line runs on and nothing is drawn there). A stacked series needs
 * a value there for the sum, so it takes the one on the straight line between the two, and past its last sample it
 * holds it for less than a step.
 */
export function joinRows(times: readonly number[], rows: (number | null)[][], frames: readonly Frame[], stacked: readonly boolean[]): (number | null)[][] {
  const steps = frameSteps(frames)
  return rows.map((row, k) => {
    const step = steps[k]
    if (!step || row.length === frames[k].times.length) return row
    const f = inTimeOrder(frames[k])
    const out = [...row]
    let next = 0
    times.forEach((t, u) => {
      while (next < f.times.length && f.times[next] <= t) next++
      const last = next - 1
      if (last < 0 || f.times[last] === t) return
      const a = f.values[last]
      if (a === null) return
      const b = next < f.times.length ? f.values[next] : null
      if (b !== null && f.times[next] - f.times[last] <= step * GAP_STEPS) {
        out[u] = stacked[k] ? a + ((b - a) * (t - f.times[last])) / (f.times[next] - f.times[last]) : NO_SAMPLE
      } else if (stacked[k] && t - f.times[last] < step) out[u] = a
    })
    return out
  })
}
