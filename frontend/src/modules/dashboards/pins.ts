// Values pinned for comparison (8-10): a panel whose ext.pins names a variable and up to six of its values reads its
// queries once more for each pinned value, with that variable set to it, and draws the series over the chosen ones.
// The panel's own selection stays as it is. Only the panel with the key sends them, only while it is on the screen.

import type { Panel } from './model'
import { panelRequests, type PanelContext, type PanelRequest } from './queries'
import type { PanelResult } from './panels/common'

/** The most values a panel pins: its reads are at most (1 + PIN_MAX) times its own. */
export const PIN_MAX = 6
export const PIN_MARK = '~pin'

export interface Pins {
  variable: string
  values: string[]
}

/** The panel's pins as ext.pins writes them: a variable name and values (strings, at most PIN_MAX, each once); none when it does not. */
export function pinsOf(panel: Panel): Pins | null {
  const raw = (panel.ext ?? {}).pins as { variable?: unknown; values?: unknown } | undefined
  if (!raw || typeof raw.variable !== 'string' || !raw.variable || !Array.isArray(raw.values)) return null
  const values = [...new Set(raw.values.filter((v): v is string => typeof v === 'string' && v !== ''))].slice(0, PIN_MAX)
  return values.length > 0 ? { variable: raw.variable, values } : null
}

/**
 * A variable set to one value by a repeated panel or a pin: written as a single value (`="$v"` takes it as it is), and
 * regex-escaped inside `=~` and `!~` strings. A variable that only ever holds one value is left as it is: its value
 * may be a pattern.
 */
export const oneValue = <V extends object>(v: V, value: string): V => {
  const several = v as { multi?: boolean; includeAll?: boolean }
  return { ...v, ...(several.multi || several.includeAll ? { multi: false, includeAll: false, one: true } : {}), value: [value], text: [value] }
}

/**
 * The requests of each pinned value: the panel's own with the variable set to it, marked `~pin<index>`. None when the
 * panel pins nothing, the variable is not a variable of the dashboard or the panel sends none of its own.
 */
export function pinnedRequests(panel: Panel, ctx: PanelContext, own: PanelRequest[]): PanelRequest[] {
  const pins = pinsOf(panel)
  if (!pins || own.length === 0 || !ctx.scope.variables.some((v) => v.name === pins.variable)) return []
  return pins.values.flatMap((value, i) => {
    const scope = { ...ctx.scope, variables: ctx.scope.variables.map((v) => (v.name === pins.variable ? oneValue(v, value) : v)) }
    return panelRequests(panel, { ...ctx, scope })
      .filter((r) => r.kind === 'prometheus' || r.kind === 'logMetric' || r.kind === 'traceMetric')
      .map((r) => ({ ...r, refId: `${r.refId}${PIN_MARK}${i}` }))
  })
}

/** The answer with the pinned series named by their value beside the panel's own. */
export function mergePins(result: PanelResult, pins: Pins): PanelResult {
  const frames = result.frames.map((f) => {
    const m = new RegExp(`${PIN_MARK}(\\d+)$`).exec(f.refId)
    if (!m) return f
    const tail = ` [${pins.values[Number(m[1])] ?? ''}]`
    return { ...f, refId: f.refId.slice(0, m.index), name: `${f.name}${tail}`, group: `pin${m[1]}`, tail }
  })
  return { ...result, frames }
}
