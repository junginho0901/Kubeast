// What the view counts as reaching a panel, in one place so the panel header, the variables bar and the tests read the
// same rule: which panels the ad hoc filters go into, and which variables the bar folds away as used by nothing.

import { adhocExcluded, adhocFor, adhocReaches, type AdhocFilter } from './adhoc'
import type { Panel } from './model'
import { variablesNamedBy } from './variables'

type Boxes = Record<string, Panel>

/** The panels the viewer's ad hoc filters go into: a shown query on a store they are written into, not left out by the dashboard, not by the viewer. */
export function adhocTargets(panels: Boxes, viewerOff: Record<string, boolean>): string[] {
  return Object.entries(panels).filter(([k, p]) => adhocReaches(p) && !adhocExcluded(p) && !viewerOff[k]).map(([k]) => k)
}

/** The filters one panel's reads carry (the same answer for its header badge and for its reads). */
export const adhocOfPanel = (panels: Boxes, name: string, filters: AdhocFilter[] | undefined, viewerOff: Record<string, boolean>): AdhocFilter[] | undefined => adhocFor(panels[name], filters, !!viewerOff[name])

/** The variables another variable's definition (or a row's own variable) is built on: they are not folded away as unused. */
export function chainedNames(names: string[], variables: unknown[], rowVariables: unknown[]): string[] {
  const all = [...variables, ...rowVariables] as Array<{ name?: string }>
  return names.filter((n) => n && variablesNamedBy(all.filter((x) => x.name !== n), [n]).length > 0)
}

/** The variables the bar folds away under one button: no panel uses them (their count is 0) and no other variable is built on them; none while the dashboard is being edited (a new variable has no panel yet). */
export function unusedVariables<V extends { name: string }>(shown: V[], usage: Record<string, string[]> | undefined, chained: string[], fold: boolean): V[] {
  return fold ? shown.filter((v) => usage?.[v.name]?.length === 0 && !chained.includes(v.name)) : []
}
