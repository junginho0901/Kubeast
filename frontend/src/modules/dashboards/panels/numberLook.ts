// What stat, gauge, bar gauge and bar chart read: the written text sizes (options.text) and the bands a
// gradient draws, one colour a threshold step with a hard edge between them (no blend).

import type { Panel, Thresholds } from '../model'
import { tokenColor } from '../format'
import { optionsOf } from './common'

export const TEXT_MIN_PX = 8
export const TEXT_MAX_PX = 200

export interface TextSizes {
  title?: number
  value?: number
  percent?: number
}

/** The sizes in px of Grafana's options.text (titleSize, valueSize, percentSize), kept from 8 to 200; none where not written. */
export function textSizes(panel: Panel): TextSizes {
  const text = (optionsOf(panel).text ?? {}) as Record<string, unknown>
  const px = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(TEXT_MAX_PX, Math.max(TEXT_MIN_PX, v)) : undefined)
  return { title: px(text.titleSize), value: px(text.valueSize), percent: px(text.percentSize) }
}

/** A piece of a scale from min (0) to max (1) in one threshold step's colour. */
export interface Band {
  from: number
  to: number
  token: string
}

/** The bands of the threshold steps over min to max, those off the scale left out. */
export function thresholdBands(thresholds: Thresholds | undefined, min: number, max: number): Band[] {
  const steps = thresholds?.steps ?? []
  const at = (v: number | null | undefined, k: number) => {
    if (k === 0 || v === null || v === undefined) return 0
    return Math.min(1, Math.max(0, thresholds?.mode === 'percentage' ? v / 100 : (v - min) / (max - min || 1)))
  }
  return steps
    .map((s, k) => ({ from: at(s.value, k), to: k + 1 < steps.length ? at(steps[k + 1].value, k + 1) : 1, token: s.color }))
    .filter((b) => b.to > b.from)
}

/** The bands inside the piece lo to hi of the scale. */
export const bandsWithin = (bands: readonly Band[], lo: number, hi: number): Band[] =>
  bands.map((b) => ({ ...b, from: Math.max(lo, b.from), to: Math.min(hi, b.to) })).filter((b) => b.to > b.from)

/** The CSS paint of a bar that covers lo to hi of the scale, running `to` a side from lo to hi. */
export function bandPaint(bands: readonly Band[], lo: number, hi: number, to: 'right' | 'left' | 'top' | 'bottom'): string | undefined {
  const inside = bandsWithin(bands, lo, hi)
  if (inside.length === 0) return undefined
  if (inside.length === 1) return tokenColor(inside[0].token)
  const pct = (v: number) => `${(((v - lo) / (hi - lo)) * 100).toFixed(2)}%`
  return `linear-gradient(to ${to}, ${inside.map((b) => `${tokenColor(b.token)} ${pct(b.from)} ${pct(b.to)}`).join(', ')})`
}

/** Whether every x of a bar chart has room for its values: a row's height lying down, a slot as wide as the longest text upright. */
export function labelsFit(size: { width: number; height: number } | undefined, count: number, longest: number, textPx: number | undefined, lying: boolean): boolean {
  if (!size || count === 0) return false
  const px = textPx ?? 12
  return lying ? size.height / count >= Math.max(16, px * 1.3) : size.width / count >= longest * px * 0.62
}
