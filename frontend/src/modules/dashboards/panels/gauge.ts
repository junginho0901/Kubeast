// The gauge's drawing. Style Arc: 240°, from 120° left of the top to 120° right of it, in a 100 × 80 box.
// Style Circle: the whole ring in a square 100 × 100 box, filling clockwise from the 12 o'clock position.

export const SWEEP = 120
export const R = 38

export type Shape = {
  /** The SVG viewBox. */
  box: string
  /** Where the arc's centre is, in that box. */
  cy: number
  /** Degrees from the top, clockwise: where the scale starts and ends. */
  from: number
  to: number
}

const ARC: Shape = { box: '0 0 100 80', cy: 54, from: -SWEEP, to: SWEEP }
// Kept just short of 360° so the path has two ends (one end at the start would draw nothing).
const RING: Shape = { box: '0 0 100 100', cy: 50, from: 0, to: 359.9 }

/** The drawing of a gauge option `shape`: the arc unless the ring is asked for. */
export const shapeOf = (shape: unknown): Shape => (shape === 'circle' ? RING : ARC)

function point(deg: number, r: number, cy: number): [number, number] {
  const a = (deg * Math.PI) / 180
  return [50 + r * Math.sin(a), cy - r * Math.cos(a)]
}

/** The SVG path of the arc from one angle to another (degrees from the top, clockwise). */
export function arcPath(from: number, to: number, r = R, cy = ARC.cy): string {
  const [x0, y0] = point(from, r, cy)
  const [x1, y1] = point(to, r, cy)
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`
}

/** Where a value stands on the scale between min and max, kept on it. */
export function angleOf(v: number, min: number, max: number, shape: Shape = ARC): number {
  return shape.from + Math.min(Math.max((v - min) / (max - min), 0), 1) * (shape.to - shape.from)
}

/** The stroke width of the arc, from the option's share of the default (0.1 to 1; the default 8 at 1). */
export function barWidthOf(factor: unknown): number {
  const f = typeof factor === 'number' && Number.isFinite(factor) ? Math.min(1, Math.max(0.1, factor)) : 1
  return 8 * f
}

/** The line cap of the arc: Grafana's Flat (a square end) or Rounded; the arc keeps its rounded ends unless Flat is asked for. */
export const capOf = (barShape: unknown): 'butt' | 'round' => (barShape === 'flat' ? 'butt' : 'round')

/** Grafana's segment count (1 to 100; 1 or fewer is the whole arc) and the share of each slot left empty between segments (0 to 1, 0.1 by default). */
export function segmentsOf(count: unknown, spacing: unknown): { count: number; spacing: number } {
  const n = typeof count === 'number' && Number.isFinite(count) ? Math.min(100, Math.floor(count)) : 1
  const s = typeof spacing === 'number' && Number.isFinite(spacing) ? Math.min(1, Math.max(0, spacing)) : 0.1
  return { count: n > 1 ? n : 1, spacing: s }
}

/** The pieces of the arc from one angle to another, cut into `count` segments with `spacing` of each slot left empty. */
export function segmentArcs(from: number, to: number, count: number, spacing: number): Array<[number, number]> {
  if (count <= 1 || to <= from) return [[from, to]]
  const slot = (to - from) / count
  const gap = slot * Math.min(0.95, Math.max(0, spacing))
  return Array.from({ length: count }, (_, i) => [from + i * slot + gap / 2, from + (i + 1) * slot - gap / 2] as [number, number])
}

/**
 * The segments the filled part touches, each drawn whole: Grafana fills a segment fully even where the value falls inside
 * it. The cells are the track's own, so a filled cell lies where its empty one does. Without segments it is the span itself.
 */
export function filledSegments(from: number, to: number, count: number, spacing: number, lo: number, hi: number): Array<[number, number]> {
  if (hi <= lo) return []
  if (count <= 1) return [[lo, hi]]
  const slot = (to - from) / count
  return segmentArcs(from, to, count, spacing).filter((_, i) => {
    const a = from + i * slot
    return Math.min(a + slot, hi) - Math.max(a, lo) > 1e-6
  })
}

/** Where the filled arc starts: the neutral value (kept on the scale) when one is set, else the scale's start. */
export function neutralStart(neutral: unknown, min: number, max: number, shape: Shape = ARC): number {
  return typeof neutral === 'number' && Number.isFinite(neutral) ? angleOf(neutral, min, max, shape) : shape.from
}

/** The spot of a point on the arc at an angle, for the endpoint marker. */
export function arcPoint(deg: number, r = R, cy = ARC.cy): [number, number] {
  return point(deg, r, cy)
}

/** The text of a gauge by its textMode: whether the value and the name are written (auto keeps the value and shows the name for several series). */
export function gaugeText(mode: unknown, several: boolean): { value: boolean; name: boolean } {
  switch (mode) {
    case 'value': return { value: true, name: false }
    case 'value_and_name': return { value: true, name: true }
    case 'name': return { value: false, name: true }
    case 'none': return { value: false, name: false }
    default: return { value: true, name: several }
  }
}
