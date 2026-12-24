/** The shortest window a drag may pick, so a click or a shaking hand does not become a range. */
export const MIN_DRAG_MS = 1000
/** A drag narrower than this share of the strip is a click. */
export const MIN_DRAG_SHARE = 0.01

/**
 * The window a drag over a strip picks: `x0` to `x1` (pixels from the strip's left edge, either way round) of a strip `width`
 * wide that stands for `fromMs` to `toMs`. Whole seconds, held inside the strip; null for a click, a strip with no width
 * or a range that is no range.
 */
export function dragWindow(fromMs: number, toMs: number, x0: number, x1: number, width: number): { fromMs: number; toMs: number } | null {
  if (!(width > 0) || !(toMs > fromMs) || !Number.isFinite(x0) || !Number.isFinite(x1)) return null
  const at = (x: number) => Math.min(1, Math.max(0, x / width))
  const lo = Math.min(at(x0), at(x1))
  const hi = Math.max(at(x0), at(x1))
  if (hi - lo < MIN_DRAG_SHARE) return null
  const span = toMs - fromMs
  const start = Math.max(fromMs, Math.floor((fromMs + lo * span) / 1000) * 1000)
  const end = Math.min(toMs, Math.ceil((fromMs + hi * span) / 1000) * 1000)
  return end - start >= MIN_DRAG_MS ? { fromMs: start, toMs: end } : null
}

/** Where, as a share of the strip, a window sits (for drawing the picked part); null outside the strip. */
export function windowShare(fromMs: number, toMs: number, win: { fromMs: number; toMs: number }): { left: number; width: number } | null {
  const span = toMs - fromMs
  if (!(span > 0) || win.toMs <= fromMs || win.fromMs >= toMs) return null
  const left = Math.max(0, (win.fromMs - fromMs) / span)
  const right = Math.min(1, (win.toMs - fromMs) / span)
  return right > left ? { left, width: right - left } : null
}
