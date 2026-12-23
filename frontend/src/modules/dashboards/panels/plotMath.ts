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
