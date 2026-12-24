// The one place a panel's analysis bands go: a list of spans of time (seconds), each with the series it is about. A band
// holds a name and two times, no value (C1). The unusual stretches and the health strip's stretches fill it; a later source adds its own.
export interface AnalysisBand {
  kind: 'anomaly' | 'health'
  series: string
  // seconds since 1970
  from: number
  to: number
}

export const NO_BANDS: AnalysisBand[] = []

/** Draws each band as a tinted column over the plotting area, after the series (no element per band). Returns how many it drew. */
export function drawBands(
  u: { ctx: CanvasRenderingContext2D; bbox: { left: number; top: number; width: number; height: number }; valToPos: (v: number, scale: string, canvas?: boolean) => number },
  bands: AnalysisBand[], colour: string, pxRatio: number,
): number {
  if (bands.length === 0) return 0
  const { ctx, bbox } = u
  ctx.save()
  ctx.beginPath()
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height)
  ctx.clip()
  ctx.fillStyle = colour
  ctx.globalAlpha = 0.18
  let drawn = 0
  for (const b of bands) {
    const a = u.valToPos(b.from, 'x', true)
    const z = u.valToPos(b.to, 'x', true)
    if (!Number.isFinite(a) || !Number.isFinite(z)) continue
    // one point is a column a few pixels wide, so that it can be seen
    const left = Math.max(bbox.left, Math.min(a, z) - 2 * pxRatio)
    const right = Math.min(bbox.left + bbox.width, Math.max(a, z) + 2 * pxRatio)
    if (right <= left) continue
    ctx.fillRect(left, bbox.top, right - left, bbox.height)
    drawn++
  }
  ctx.restore()
  return drawn
}

