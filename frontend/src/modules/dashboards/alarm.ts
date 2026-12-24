// The alarm-only view's one question about a panel: is a value of it past its first threshold step? The base step is
// the "fine" colour of Grafana's thresholds, so a series whose reduced value (the panel's calc) stands in a later step
// is breaching. A panel with no steps, or whose answer holds no value, breaches nothing. The view dims the others.

import type { Panel, Thresholds } from './model'
import type { PanelResult } from './panels/common'
import { calcOf } from './panels/common'
import { reduce } from './format'

export type AlarmState = 'on' | 'off' | 'unknown'

/** The index of the step a value stands in (0 is the base step), or -1 when there is no step or no value. */
export function stepIndex(value: number | null | undefined, thresholds: Thresholds | undefined, min = 0, max = 100): number {
  const steps = thresholds?.steps ?? []
  if (steps.length === 0 || value === null || value === undefined || !Number.isFinite(value)) return -1
  const v = thresholds?.mode === 'percentage' ? (max === min ? 0 : ((value - min) / (max - min)) * 100) : value
  let at = 0
  steps.forEach((step, i) => {
    if (i > 0 && step.value !== null && step.value !== undefined && v >= step.value) at = i
  })
  return at
}

/** Whether a panel's answer stands past its first threshold step; unknown while it has no answer to look at. */
export function alarmOf(panel: Panel, result: PanelResult | null | undefined): AlarmState {
  if (!result) return 'unknown'
  const defaults = panel.fieldDefaults
  if (!defaults?.thresholds || result.frames.length === 0) return 'off'
  const calc = calcOf(panel)
  for (const frame of result.frames) {
    if (stepIndex(reduce(frame.values, calc), defaults.thresholds, defaults.min ?? 0, defaults.max ?? 100) > 0) return 'on'
  }
  return 'off'
}
