// The view's quick toggles on a time series panel: the legend, the stacking, the y axis and the tooltip, switched for the
// person looking and kept nowhere (not in the address, not in the dashboard). What is saved stays what the panel's
// editor wrote; these only draw the panel another way until the page is left. Each is a function of the panel and the
// toggles, so the view and the tests read the same rule.

import type { Panel } from './model'

export type QuickKey = 'legend' | 'stack' | 'axis' | 'tooltip'
export const QUICK_KEYS: readonly QuickKey[] = ['legend', 'stack', 'axis', 'tooltip']

/** What a toggle asks for: true is shown (legend, axis, tooltip) or stacked; a key that is absent is as the panel was saved. */
export type Quick = Partial<Record<QuickKey, boolean>>

type Bag = Record<string, unknown>
const bag = (v: unknown): Bag => (v && typeof v === 'object' ? (v as Bag) : {})

/** Only a time series panel has all four. */
export const quickOffered = (panel: Panel | undefined): boolean => panel?.kind === 'timeseries'

/** The kinds that draw a legend: "p l" and "d l" show or hide it on each (the other three toggles stay a time series' own). */
export const LEGEND_KINDS: readonly string[] = ['timeseries', 'barchart', 'piechart', 'histogram', 'trend', 'xychart', 'candlestick', 'state-timeline', 'status-history']
export const legendOffered = (panel: Panel | undefined): boolean => panel !== undefined && LEGEND_KINDS.includes(panel.kind)

/** What the panel draws now for one key, the toggles over what it was saved with. */
export function quickValue(panel: Panel, quick: Quick | undefined, key: QuickKey): boolean {
  const asked = quick?.[key]
  if (asked !== undefined) return asked
  const options = bag(panel.options)
  const custom = bag(bag(panel.ext)['fieldConfig.defaults.custom'])
  if (key === 'legend') {
    const legend = bag(options.legend)
    return legend.showLegend !== false && legend.displayMode !== 'hidden'
  }
  if (key === 'stack') {
    const mode = bag(custom.stacking).mode
    return mode === 'normal' || mode === 'percent'
  }
  if (key === 'axis') return custom.axisPlacement !== 'hidden'
  return bag(options.tooltip).mode !== 'none'
}

/** The toggles with one key turned over from what the panel draws now. */
export function toggled(panel: Panel, quick: Quick | undefined, key: QuickKey): Quick {
  return { ...quick, [key]: !quickValue(panel, quick, key) }
}

/** The panel as the toggles ask it drawn; the panel itself (same object) when none changes anything. */
export function withQuick(panel: Panel, quick: Quick | undefined): Panel {
  if (!quick || !legendOffered(panel)) return panel
  // a kind that is not a time series has the legend toggle only
  const own = quickOffered(panel)
  const keys = QUICK_KEYS.filter((k) => (own || k === 'legend') && quick[k] !== undefined && quick[k] !== quickValue(panel, undefined, k))
  if (keys.length === 0) return panel
  const options: Bag = { ...bag(panel.options) }
  const ext: Bag = { ...bag(panel.ext) }
  const custom: Bag = { ...bag(ext['fieldConfig.defaults.custom']) }
  for (const k of keys) {
    const on = quick[k] as boolean
    if (k === 'legend') {
      const legend: Bag = { ...bag(options.legend), showLegend: on }
      // a panel saved with displayMode "hidden" stays hidden whatever showLegend says: showing it means a list
      if (on && legend.displayMode === 'hidden') legend.displayMode = 'list'
      options.legend = legend
    }
    if (k === 'tooltip') options.tooltip = { ...bag(options.tooltip), mode: on ? 'multi' : 'none' }
    else if (k === 'stack') custom.stacking = { ...bag(custom.stacking), mode: on ? 'normal' : 'none' }
    else custom.axisPlacement = on ? 'auto' : 'hidden'
  }
  if (!own) return { ...panel, options }
  ext['fieldConfig.defaults.custom'] = custom
  return { ...panel, options, ext }
}

/** "p l": the toggles with the legend of one panel turned over, or none (null) for a panel that has no legend toggle (a kind that draws no legend, or not there). */
export function legendOfPanelTo(panels: Record<string, Panel>, quicks: Record<string, Quick>, name: string): Record<string, Quick> | null {
  const panel = panels[name]
  if (!legendOffered(panel)) return null
  return { ...quicks, [name]: toggled(panel, quicks[name], 'legend') }
}

/** "d l": every legend as one answer: hidden when any panel of a kind that draws a legend shows its own (the person wants them gone), else shown. */
export function allLegends(panels: Record<string, Panel>, quicks: Record<string, Quick>): boolean {
  const series = Object.entries(panels).filter(([, p]) => legendOffered(p))
  return !series.some(([name, p]) => quickValue(p, quicks[name], 'legend'))
}

/** The toggles after "d l": each legend-drawing panel's legend set to the one answer of allLegends, the other toggles kept. */
export function legendsTo(panels: Record<string, Panel>, quicks: Record<string, Quick>): Record<string, Quick> {
  const on = allLegends(panels, quicks)
  const out: Record<string, Quick> = { ...quicks }
  for (const [name, p] of Object.entries(panels)) if (legendOffered(p)) out[name] = { ...out[name], legend: on }
  return out
}
