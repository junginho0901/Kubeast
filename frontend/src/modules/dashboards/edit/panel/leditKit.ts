// The kit of the L (editor controls) tests: a panel is changed the way the options pane changes it (the option table's
// def, the value the control writes, the form written back into the panel) and the result is read by the drawing code.

import { expect } from 'vitest'

import type { Panel } from '../../model'
import { applyPanelForm, panelForm } from '../draft'
import { CUSTOM_KEY, OPTION_DEFS, isActive, optionsFor, rawIn, readAt, shownValue, valueToWrite, withOption, type OptionDef } from './optionTable'

export const defOf = (id: string): OptionDef => {
  const d = OPTION_DEFS.find((x) => x.id === id)
  if (!d) throw new Error(`no option ${id}`)
  return d
}

export const blank = (kind: string, extra: Partial<Panel> = {}): Panel => ({ kind, queries: [], ...extra }) as Panel

/** The panel after the person chose a value in the option's control (a switch's boolean, a choice's value, a number's text, a calcs' list). */
export function choose(panel: Panel, id: string, chosen: string | boolean | string[], gap?: number): Panel {
  const form = panelForm(panel)
  const change = withOption(form, defOf(id), valueToWrite(defOf(id), chosen, gap))
  if (!change) throw new Error('the options text is not an object')
  return applyPanelForm(panel, { ...form, ...change })
}

/** What the control of the option shows for the panel. */
export const shown = (panel: Panel, id: string): string | boolean | string[] => {
  const def = defOf(id)
  return shownValue(def, rawIn(panelForm(panel), def))
}

/** Whether the pane has the control for the option while the panel is as it is. */
export const active = (panel: Panel, id: string): boolean => isActive(panelForm(panel), defOf(id))

/** Whether the pane offers the option for the kind. */
export const offered = (kind: string, id: string): boolean => optionsFor(kind).some((d) => d.id === id)

/** The value written in the panel at the option's place (its options, its draw settings or its ext), undefined where nothing is. */
export function writtenOf(panel: Panel, id: string): unknown {
  const def = defOf(id)
  const root: unknown = def.home === 'options' ? panel.options : def.home === 'custom' ? (panel.ext ?? {})[CUSTOM_KEY] : panel.ext
  return readAt(root as Record<string, unknown> | undefined, def.path)
}

export interface Case {
  id: string
  kinds: string[]
  // what the control hands over (a switch's boolean, a choice's value, a number's text, a calcs' list)
  chosen: string | boolean | string[]
  // what the panel then holds at the option's place
  written: unknown
  // what the drawing code reads of the panel, and what it reads of a panel with nothing written
  read: (p: Panel) => unknown
  got: unknown
  dflt: unknown
}

/** The checks every option has: offered, written where the drawing reads it, read by it, and written as nothing when the default is chosen again. */
export function checkCase(c: Case): void {
  for (const kind of c.kinds) {
    const def = defOf(c.id)
    const at = `${c.id} on ${kind}`
    expect(offered(kind, c.id), `${at}: offered`).toBe(true)
    const p = choose(blank(kind), c.id, c.chosen)
    expect(writtenOf(p, c.id), `${at}: written`).toEqual(c.written)
    expect(c.read(p), `${at}: read`).toEqual(c.got)
    expect(c.read(blank(kind)), `${at}: default`).toEqual(c.dflt)
    // the control shows what is written, and the default while nothing is
    expect(shown(p, c.id), `${at}: shown`).toEqual(c.chosen)
    const empty: string | boolean = def.type === 'number' || def.type === 'text' || def.type === 'names' ? '' : (def.fallback as string | boolean)
    expect(writtenOf(choose(p, c.id, empty), c.id), `${at}: back to the default`).toBeUndefined()
  }
}

/** The kinds that are not offered the option. */
export function notOffered(id: string, kinds: string[]): void {
  for (const kind of ALL_KINDS.filter((k) => !kinds.includes(k))) expect(offered(kind, id), `${id} is not offered to ${kind}`).toBe(false)
}

export const ALL_KINDS = ['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'logs', 'traces', 'barchart', 'histogram', 'piechart', 'heatmap', 'trend', 'xychart', 'candlestick', 'state-timeline', 'status-history', 'text']

/** The panel's draw settings (ext fieldConfig.defaults.custom). */
export const customOfPanel = (panel: Panel): Record<string, unknown> => ((panel.ext ?? {})['fieldConfig.defaults.custom'] ?? {}) as Record<string, unknown>
