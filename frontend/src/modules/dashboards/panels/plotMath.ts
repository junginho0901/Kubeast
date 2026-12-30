// Where a mark goes in the plot of the trend, XY chart and candlestick panels: a 100 by 100 box stretched over the panel.

export const GRID = [0, 50, 100]

/** A line through points already placed in plot units. */
export const linePath = (pts: { x: number; y: number }[]): string => pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join('')

/** A zero-length segment at each point: drawn with a round cap, each is a dot of the stroke's pixel width. */
export const dotsPath = (pts: { x: number; y: number }[]): string => pts.map((p) => `M${p.x.toFixed(2)} ${p.y.toFixed(2)}h0`).join('')

/** A value's place on an axis, in the plot's 0 to 100 units, the larger values higher up for y. */
export const place = (v: number, min: number, max: number, flip: boolean): number => {
  const f = Math.min(1, Math.max(0, (v - min) / (max - min))) * 100
  return flip ? 100 - f : f
}

/** A tick of an axis: where it stands, in percent of the plot (from the top for y, from the left for x), and its words. */
export interface Tick {
  at: number
  text: string
}

/** Round values inside min to max, about `count` steps apart (1, 2, 2.5 or 5 times a power of ten; whole numbers with `whole`). */
export function niceTicks(min: number, max: number, count = 5, whole = false): number[] {
  const span = max - min
  if (!(span > 0) || !Number.isFinite(span)) return Number.isFinite(min) ? [min] : []
  const raw = span / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  let step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag
  if (whole) step = Math.max(1, Math.ceil(step))
  const out: number[] = []
  const first = Math.ceil(min / step - 1e-9) * step
  for (let i = 0; i <= count * 2; i++) {
    const v = Number((first + i * step).toPrecision(12))
    if (v > max + step * 1e-9) break
    out.push(v)
  }
  return out
}

/** The powers of the base inside min to max, every few of them past six (the two ends where fewer than two fall inside). */
export function logTicks(min: number, max: number, base: number): number[] {
  const out: number[] = []
  if (min > 0 && max > min) {
    for (let k = Math.ceil(Math.log(min) / Math.log(base) - 1e-9); k < 1000; k++) {
      const v = base ** k
      if (v > max * (1 + 1e-9)) break
      out.push(v)
    }
  }
  if (out.length < 2) return [min, max]
  const step = Math.ceil(out.length / 6)
  return out.filter((_, i) => i % step === 0)
}

/**
 * The ticks of a symlog axis: zero and the signed powers of the base inside min to max, each at least a seventh of the
 * axis from the one nearer zero, as `map` lays it out (the two ends where fewer than two are left).
 */
export function symlogTicks(min: number, max: number, base: number, map: (v: number) => number): number[] {
  const gap = (map(max) - map(min)) / 7
  const side = (sign: 1 | -1): number[] => {
    const end = sign > 0 ? max : -min
    const out: number[] = []
    let last = map(0)
    for (let k = 0; k < 1100 && base ** k <= end * (1 + 1e-9); k++) {
      const v = sign * base ** k
      if (v < min || v > max || Math.abs(map(v) - last) < gap) continue
      out.push(v)
      last = map(v)
    }
    return out
  }
  const out = [...side(-1).reverse(), ...(min <= 0 && max >= 0 ? [0] : []), ...side(1)]
  return out.length >= 2 ? out : [min, max]
}

/** The room an x axis' words are given without measuring the panel: up to 340 px of the narrow mono font once the two end words are pushed inward. */
const X_TICK_CHARS = 40

/** Every few of the x ticks, so that words of this length do not run into each other; none where not even two have room. */
export function thinTicks(ticks: Tick[]): Tick[] | undefined {
  const room = Math.floor(X_TICK_CHARS / (ticks.reduce((n, k) => Math.max(n, k.text.length), 0) + 2))
  if (ticks.length <= room) return ticks
  if (room < 2) return undefined
  const step = Math.ceil(ticks.length / room)
  return ticks.filter((_, i) => i % step === 0)
}

/** The y ticks of an axis from min to max: the larger values higher up, placed by `map` (a log or symlog scale). */
export const yTicksOf = (values: readonly number[], min: number, max: number, word: (v: number) => string, map: (v: number) => number = (v) => v): Tick[] =>
  values.map((v) => ({ at: place(map(v), map(min), map(max), true), text: word(v) }))

/** The x ticks of an axis from min to max. */
export const xTicksOf = (values: readonly number[], min: number, max: number, word: (v: number) => string): Tick[] =>
  values.map((v) => ({ at: place(v, min, max, false), text: word(v) }))
