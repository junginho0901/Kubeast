// How a stat tile sizes its value to its box (Grafana's BigValueLayout: the value takes the box, the unit stays small
// beside it). The size follows the box's height and width, 24px or more unless only a smaller one shows the whole value.

export const STAT_MIN_PX = 24
export const STAT_MAX_PX = 200

// the share of the tile's height a value takes; the sparkline is drawn behind the value, so it takes none of it
const HEIGHT_SHARE = 0.5
// the share of the panel's own height (its whole cell: title line and padding included) the value takes at least
export const PANEL_HEIGHT_SHARE = 0.4
// the height of a digit in em (measured on Inter, a system font's is no taller): the share is of the digit glyphs, not of the line box
export const DIGIT_EM = 0.73
// the share of the tile's height the value's line box may take at most
const MAX_BOX_SHARE = 0.85
// the width of a digit in em, a little over so a text of that many characters fits
const CHAR_EM = 0.62

/** The state a stat's value takes while its thresholds name none: Grafana's base step, green. */
export const DEFAULT_STAT_THRESHOLDS = { mode: 'absolute' as const, steps: [{ value: null, color: 'state-ok' }] }

/**
 * The value's font size in pixels for a tile and the characters it holds (the unit's included at its smaller size).
 * panelHeight is the whole panel's: the value's digits take at least 40 % of it, as far as the width and the tile allow.
 */
export function statValuePx(box: { width: number; height: number }, chars: number, panelHeight = 0): number {
  if (box.width <= 0 || box.height <= 0) return STAT_MIN_PX
  const byHeight = Math.min(box.height * MAX_BOX_SHARE, Math.max(box.height * HEIGHT_SHARE, (panelHeight * PANEL_HEIGHT_SHARE) / DIGIT_EM))
  // the box's inner width, less the tile's padding
  const byWidth = Math.max(0, box.width - 16) / (Math.max(1, chars) * CHAR_EM)
  return Math.round(Math.min(STAT_MAX_PX, Math.max(STAT_MIN_PX, Math.min(byHeight, byWidth))))
}

/** The unit's size beside a value: 40 % of it, never below 12px. */
export const statUnitPx = (valuePx: number): number => Math.max(12, Math.round(valuePx * 0.4))

// the smallest size a value that would otherwise be cut is drawn at
export const STAT_FIT_MIN_PX = 12

/**
 * The size for a figure that measured `natural` pixels at `px` in `room` pixels. statValuePx only estimates the glyphs'
 * widths, which change with the font, its optical size and the unit; a drawn figure that does not fit is scaled by what
 * it measured, below STAT_MIN_PX where only that shows the whole value.
 */
export function fittedPx(px: number, natural: number, room: number): number {
  if (room <= 0 || natural <= room) return px
  return Math.max(STAT_FIT_MIN_PX, Math.min(px - 1, Math.floor((px * room) / natural)))
}

/** A coloured figure's colour: the token's, two fifths ink below 24px, where WCAG asks small text's contrast (token-pairs.json). */
export const figureColour = (color: string, px: number): string => (px < STAT_MIN_PX ? `color-mix(in srgb, ${color} 60%, var(--color-ink))` : color)

/** Points of a sparkline, at most one per pixel of the box's width (the read's points are already that few). */
export function sparkPoints(values: (number | null)[], widthPx: number): Array<[number, number]> {
  const real = values.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] !== null && Number.isFinite(p[1]))
  const keep = Math.max(2, Math.floor(widthPx) || real.length)
  const stride = real.length > keep ? Math.ceil(real.length / keep) : 1
  const out: Array<[number, number]> = []
  real.forEach(([i, v], n) => {
    if (n % stride === 0 || n === real.length - 1) out.push([i, v])
  })
  return out
}

/** Grafana's colour modes: `background` and `background_solid` fill the box (here one flat tint), `none` colours nothing, and `value` (Grafana's default, so any other word) colours the figure's text. */
export const tintOf = (mode: string): boolean => mode === 'background' || mode === 'background_solid'
export const colourOf = (mode: string): boolean => mode !== 'none' && !tintOf(mode)

/** The change over a series' range in percent, last real value against the first (Grafana's percent change), over the first value's size (its absolute value); null with fewer than two values. */
export function percentChangeOf(values: (number | null)[]): number | null {
  let first: number | null = null
  let last: number | null = null
  let real = 0
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue
    if (first === null) first = v
    last = v
    real++
  }
  if (first === null || last === null || real < 2) return null
  // from nothing the change is the whole of it: +100 % up to a value above 0, -100 % to one below, 0 when both are 0
  if (first === 0) return last > 0 ? 100 : last < 0 ? -100 : 0
  return ((last - first) / Math.abs(first)) * 100
}

/** The text of a change: a sign, one decimal, a percent sign ("+12.5%", "-3.0%", "0.0%"). */
export function percentChangeText(pct: number): string {
  const n = Math.round(pct * 10) / 10
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
}

/** The token a change is drawn in: standard colours a rise ok and a fall critical, inverted the other way, same_as_value the value's own; none for no change. */
export function percentChangeToken(pct: number, mode: unknown, valueToken: string): string {
  if (mode === 'same_as_value') return valueToken
  if (Math.round(pct * 10) === 0) return 'neutral'
  const up = pct > 0
  const good = mode === 'inverted' ? !up : up
  return good ? 'state-ok' : 'state-crit'
}

/** The layout of a stat tile whose box is wide and short: the name beside the value. */
export const isWideTile = (box: { width: number; height: number }): boolean => box.height > 0 && box.width >= box.height * 3

/** Wide layout is on unless wideLayout is false, and the stat docs apply it with the text mode "value and name" only. */
export const usesWideLayout = (wideLayout: unknown, textMode: string): boolean => wideLayout !== false && textMode === 'value_and_name'
