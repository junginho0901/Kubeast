// The point of a trend or XY plot the pointer is near, worked out in pixels: the plot is drawn in 100 by 100 units stretched
// over its box, so a distance in units means different things across and up, and the box's size is what turns it back.

export interface ProbePoint {
  /** The series the point is of (its place in the panel's list). */
  s: number
  /** Where it is drawn, in the plot's 0 to 100 units (y already flipped). */
  x: number
  y: number
  /** The values it stands for, across and up: the readout is worked out from them when the pointer is on it, not for every point. */
  vx: number
  vy: number
}

/** What the readout says of a point: the label also heads the menu a click opens; the tip is longer (every series at the point's place, one to a line). */
export interface ProbeText {
  label: string
  tip?: string
}

/** How far from a point (pixels) the pointer may be and still read it. */
export const PROBE_RADIUS = 32

/** The point nearest the pointer (`fx`, `fy` in the plot's units) inside the radius, or null; the first of two equally near wins. */
export function nearestPoint(points: readonly ProbePoint[], fx: number, fy: number, width: number, height: number, radius = PROBE_RADIUS): ProbePoint | null {
  if (!(width > 0) || !(height > 0)) return null
  let best: ProbePoint | null = null
  let bestD = radius * radius
  for (const p of points) {
    const dx = ((p.x - fx) / 100) * width
    const dy = ((p.y - fy) / 100) * height
    const d = dx * dx + dy * dy
    if (d < bestD || (best === null && d <= bestD)) {
      best = p
      bestD = d
    }
  }
  return best
}

/** The pointer's place in the plot's units from its box and the pointer's place on the page; null for an empty box. */
export function unitsAt(box: { left: number; top: number; width: number; height: number }, clientX: number, clientY: number): { fx: number; fy: number } | null {
  if (!(box.width > 0) || !(box.height > 0)) return null
  return { fx: ((clientX - box.left) / box.width) * 100, fy: ((clientY - box.top) / box.height) * 100 }
}
