// The view's quick edit of a panel: its unit, range, thresholds, legend, tooltip and a saved look (a style preset), changed
// in a small window instead of the panel editor. It reads and writes the editor's own form (draft.ts) and its option
// table (the editor's legend and tooltip controls), and the values are judged by the editor's rule (panelFormProblems), so
// the two screens never differ on what a value may be. What the person changed is kept as a patch of that form, laid over
// the panel as it is now, so a panel that someone else changed meanwhile keeps its other fields. A panel that draws no
// value (text, the lists that read their own route) has none of it, and a library panel is the library's to change.

import { applyPanelForm, panelForm, panelFormProblems, type FieldProblem, type PanelForm } from './edit/draft'
import { optionsBag, optionsFor, writeAt, type OptionDef } from './edit/panel/optionTable'
import { withStyle, type PanelStyle } from './edit/panelClip'
import { isDrawn, type Dashboard, type Panel, type Visibility } from './model'
import { isSelfRead } from './panels/listKinds'
import { saveDashboard, type SaveOutcome } from './writes'
import type { dashboardsApi } from './api'

/** What the person changed: the form's fields that differ from the panel. */
export type QuickPatch = Partial<PanelForm>

/** Offered for a panel that draws values from its queries, to a person who may change the dashboard, outside the edit mode, a preview and the large window. */
export function quickEditOffered(panel: Panel | undefined, i: { mayWrite: boolean; editing: boolean; preview: boolean; large: boolean }): boolean {
  return !!panel && i.mayWrite && !i.editing && !i.preview && !i.large && isDrawn(panel.kind) && panel.kind !== 'text' && !isSelfRead(panel.kind)
}

/** Why a panel that is offered cannot be changed here: a library panel is shared, so a change on one dashboard would reach the others. */
export const quickEditBlock = (panel: Panel | undefined): 'library' | null => (panel?.libraryPanel ? 'library' : null)

// the few legend and tooltip controls the small window keeps; the editor's pane has the rest (sorting, width, limit, hover size, …).
// The rule: the window takes the show, mode, placement and calculations of a legend and the mode, order and zeros of a tooltip
// for each kind the table offers them to; a kind with a legend or tooltip under another id (the pie chart's placement, the bar
// gauge's and heatmap's own legend, a distribution kind's tooltip) is edited in the pane.
const QUICK_IDS = ['legend.show', 'legend.mode', 'legend.placement', 'legend.calcs', 'tooltip.mode', 'tooltip.sort', 'tooltip.hideZeros']

/** The legend and tooltip controls of the editor for this kind (none for a kind without them). */
export const quickEditOptionDefs = (kind: string): OptionDef[] => optionsFor(kind).filter((d) => QUICK_IDS.includes(d.id))

/** The panel's form with the patch over it. */
export const quickEditForm = (panel: Panel, patch: QuickPatch = {}): PanelForm => ({ ...panelForm(panel), ...patch })

/** What is wrong in the fields the window has (the other fields of the panel are not judged here). */
export function quickEditProblems(panel: Panel, patch: QuickPatch): FieldProblem[] {
  return panelFormProblems(quickEditForm(panel, patch), panelForm(panel)).filter((p) => p.field === 'min' || p.field === 'max' || p.field.startsWith('steps.'))
}

/** The panel with the patch written as the editor writes it, the same object when nothing changed. */
export const quickEditApply = (panel: Panel, patch: QuickPatch): Panel => applyPanelForm(panel, quickEditForm(panel, patch))

/** The patch that turns the panel into `next` (the form's fields that differ). */
export function patchBetween(panel: Panel, next: Panel): QuickPatch {
  const from = panelForm(panel)
  const to = panelForm(next)
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(to) as (keyof PanelForm)[]) if (JSON.stringify(to[key]) !== JSON.stringify(from[key])) out[key] = to[key]
  return out as QuickPatch
}

/** The presets of this browser a panel of this kind takes (same kind: its options are written over too). */
export const presetsFor = (panel: Panel, all: { name: string; style: PanelStyle }[]) => all.filter((p) => p.style.kind === panel.kind)

/** The patch after a preset is written over the panel as the patch makes it. */
export function patchWithPreset(panel: Panel, patch: QuickPatch, style: PanelStyle): QuickPatch {
  return patchBetween(panel, withStyle(quickEditApply(panel, patch), style))
}

/** Whether a patch changes anything of the panel. */
export const quickEditChanged = (panel: Panel, patch: QuickPatch): boolean => quickEditApply(panel, patch) !== panel

export type QuickSave = { kind: 'saved' } | { kind: 'conflict'; reason: string } | { kind: 'refused'; reason: string; viewOnly?: boolean }

/**
 * Writes the panel into the dashboard through the dashboard's own save (the check first, the update at the version read,
 * the audit row the service writes), never over a newer version. A library panel is not written: the save sends only the
 * link of such a panel, so its changed values would be lost under a "saved".
 */
export async function saveQuickEdit(
  api: Pick<typeof dashboardsApi, 'validate' | 'create' | 'update'>,
  i: { id?: string; dashboard: Dashboard; name: string; panel: Panel; visibility?: Visibility; libraryWords: string },
): Promise<QuickSave> {
  if (quickEditBlock(i.dashboard.spec.panels[i.name]) || quickEditBlock(i.panel)) return { kind: 'refused', reason: i.libraryWords }
  const dashboard = { ...i.dashboard, spec: { ...i.dashboard.spec, panels: { ...i.dashboard.spec.panels, [i.name]: i.panel } } }
  const result: SaveOutcome = await saveDashboard(api, { id: i.id, dashboard, visibility: i.visibility, message: `Quick edit: ${i.name}` })
  if (result.kind === 'saved') return { kind: 'saved' }
  if (result.kind === 'conflict') return { kind: 'conflict', reason: result.reason }
  return { kind: 'refused', reason: result.kind === 'invalid' ? result.problems.map((x) => x.message).join('; ') : result.reason, ...(result.kind === 'refused' && result.viewOnly ? { viewOnly: true } : {}) }
}

type Bag = Record<string, unknown>
const isBag = (v: unknown): v is Bag => !!v && typeof v === 'object' && !Array.isArray(v)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

// The leaves of a value: the objects are walked, anything else (a number, a text, a list, an empty object) is one leaf at its path.
function leaves(v: unknown, path: string[] = [], out: Map<string, { path: string[]; value: unknown }> = new Map()) {
  if (isBag(v) && Object.keys(v).length > 0) for (const k of Object.keys(v)) leaves(v[k], [...path, k], out)
  else out.set(JSON.stringify(path), { path, value: v })
  return out
}

/** The paths at which `mine` differs from `base`, each with my value (undefined where I took the key out). */
function leafChanges(base: unknown, mine: unknown): { path: string[]; value: unknown }[] {
  const a = leaves(base)
  const b = leaves(mine)
  const out: { path: string[]; value: unknown }[] = []
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    if (!same(a.get(key)?.value, b.get(key)?.value)) out.push({ path: (b.get(key) ?? a.get(key))?.path ?? [], value: b.get(key)?.value })
  }
  return out
}

const at = (v: unknown, path: string[]): unknown => path.reduce<unknown>((x, k) => (isBag(x) ? x[k] : undefined), v)

// A thresholds list read by step, so one step's value is one leaf (lists of another length are one leaf whole).
const stepsBag = (...lists: PanelForm['steps'][]): Bag[] | null => (lists.every((l) => l.length === lists[0].length) ? lists.map((l) => Object.fromEntries(l.map((s, i) => [String(i), s]))) : null)

/**
 * My patch laid over a panel that was read again at a newer version. `base` is the form of the panel I started from. A form field
 * is taken apart to its leaves (an option, a custom setting, a threshold step) and only the leaves I changed are written over
 * the newer panel; a leaf that the newer panel changed too is left as the other person saved it and named in `clashed`.
 */
export function rebasePatch(base: PanelForm, patch: QuickPatch, theirs: PanelForm): { patch: QuickPatch; clashed: string[] } {
  const out: Record<string, unknown> = {}
  const clashed: string[] = []
  for (const key of Object.keys(patch) as (keyof PanelForm)[]) {
    const mine = patch[key]
    if (key === 'options') {
      const b = optionsBag(base.options)
      const m = optionsBag(String(mine))
      const t = optionsBag(theirs.options)
      if (b && m && t) {
        let bag: Bag = t
        for (const c of leafChanges(b, m)) {
          if (same(at(t, c.path), at(b, c.path))) bag = writeAt(bag, c.path, c.value)
          else clashed.push(`options.${c.path.join('.')}`)
        }
        if (!same(bag, t)) out.options = Object.keys(bag).length > 0 ? JSON.stringify(bag, null, 2) : ''
        continue
      }
    } else if (key === 'custom') {
      let bag: Bag = theirs.custom
      for (const c of leafChanges(base.custom, mine)) {
        if (same(at(theirs.custom, c.path), at(base.custom, c.path))) bag = writeAt(bag, c.path, c.value)
        else clashed.push(`custom.${c.path.join('.')}`)
      }
      if (!same(bag, theirs.custom)) out.custom = bag
      continue
    } else if (key === 'steps') {
      const lists = stepsBag(base.steps, patch.steps ?? base.steps, theirs.steps)
      if (lists) {
        const next = theirs.steps.map((s) => ({ ...s }))
        for (const c of leafChanges(lists[0], lists[1])) {
          const [i, field] = c.path
          if (same(at(lists[2], c.path), at(lists[0], c.path))) (next[Number(i)] as Record<string, unknown>)[field] = c.value
          else clashed.push(`steps.${i}.${field}`)
        }
        if (!same(next, theirs.steps)) out.steps = next
        continue
      }
    }
    // a field that is one value (a unit, a number, a switch), or a list whose shape moved: mine only where the newer panel left it as I found it
    if (same(theirs[key], base[key])) out[key] = mine
    else if (!same(theirs[key], mine)) clashed.push(String(key))
  }
  return { patch: out as QuickPatch, clashed }
}

// What a conflict carries over a re-read: the dashboard's view is made again at the newer version, so the person's patch waits
// here with the form of the panel it started from, and is taken only by a view of a newer version than the one it was made at.
let carried: { id: string; name: string; patch: QuickPatch; base: PanelForm; version: number } | null = null
export const carryQuickEdit = (id: string, name: string, patch: QuickPatch, base: PanelForm, version: number): void => { carried = { id, name, patch, base, version } }
export const carriedQuickEdit = (id: string, version: number): { name: string; patch: QuickPatch; base: PanelForm } | null => (carried && carried.id === id && carried.version < version ? carried : null)
export const dropCarriedQuickEdit = (): void => { carried = null }
