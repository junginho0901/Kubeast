// What the options pane says about the form as a whole: how many settings of each group differ from their default, the
// patch that puts them all back, and what a change of kind leaves unread. Pure, so the pane and its tests share it.

import type { PanelForm } from '../draft'
import { hasKindOptions as hasDistributionOptions, parseOptions } from './kindValues'
import { KIND_OPTIONS } from './optionSpecs'
import { optionsFor, rawIn } from './optionTable'

const bagOf = (form: PanelForm) => (form.kind === 'text' ? {} : parseOptions(form.options) ?? {})

/** The settings of a group that are not at their default, by the pane's group id (a group with none is absent). */
export function changedCounts(form: PanelForm): Record<string, number> {
  const out: Record<string, number> = {}
  const add = (id: string, n: number) => {
    if (n > 0) out[id] = (out[id] ?? 0) + n
  }
  add('values', [form.unit, form.min, form.max, form.decimals, form.noValue, form.displayName].filter((v) => v.trim() !== '').length)
  add('colours', form.colorMode ? 1 : 0)
  add('thresholds', form.thresholds ? 1 : 0)
  add('mappings', form.mappings.length)
  add('overrides', form.overrides.length)
  add('links', form.links.length)
  add('frame', (form.transparent ? 1 : 0) + (form.autoHeight ? 1 : 0))
  add('adhoc', form.adhocExclude ? 1 : 0)
  add('rowSelect', form.rowColumn && form.rowVariable ? 1 : 0)
  if (form.kind !== 'text') {
    const bag = bagOf(form)
    add('advanced', form.options.trim() ? 1 : 0)
    add('kindOptions', Object.keys(bag).length)
    for (const g of new Set(optionsFor(form.kind).map((d) => d.group))) {
      const defs = optionsFor(form.kind).filter((d) => d.group === g)
      const n = defs.filter((d) => rawIn({ ...form, options: JSON.stringify(bag) }, d) !== undefined).length
      add(`opt-${g}`, n)
    }
  }
  return out
}

/** The total of the settings changed from their defaults (one count for each setting, a group's JSON counted once). */
export const changedTotal = (form: PanelForm): number => {
  const counts = changedCounts(form)
  // the options JSON is shown in three groups at once: count each key once
  const optionGroups = Object.keys(counts).filter((id) => id === 'kindOptions' || id === 'advanced' || id.startsWith('opt-'))
  // a group of the table counts the settings of its controls wherever they are kept; the draw settings and the ext keys are counted below, so only the options' own count here
  const inOptions = form.kind === 'text' ? [] : [...new Set(optionsFor(form.kind).map((d) => d.group))].map((g) => optionsFor(form.kind).filter((d) => d.group === g && d.home === 'options' && rawIn(form, d) !== undefined).length)
  const options = form.kind === 'text' || !form.options.trim() ? 0 : Math.max(1, counts.kindOptions ?? 0, ...inOptions)
  const rest = Object.keys(counts).filter((id) => !optionGroups.includes(id)).reduce((sum, id) => sum + counts[id], 0)
  return rest + options + (Object.keys(form.custom).length > 0 && form.kind !== 'text' ? 1 : 0) + Object.keys(form.extra).length
}

/** The form fields that put every setting back to its default; the panel's title, kind, queries and place stay. */
export function defaultsPatch(form: PanelForm): Partial<PanelForm> {
  return {
    unit: '', min: '', max: '', decimals: '', noValue: '', displayName: '',
    colorMode: '', colorToken: '', thresholds: false, thresholdsMode: 'absolute',
    mappings: [], overrides: [], links: [], extra: {}, transparent: false, autoHeight: false, adhocExclude: false, rowColumn: '', rowVariable: '',
    ...(form.kind === 'text' ? {} : { options: '', custom: {} }),
  }
}

/** The names of what the form holds that `to` does not read, when the kind changed from `from`: options keys it has no control for and draw settings it has none of. */
export function carriedUnread(form: PanelForm, from: string, to: string): string[] {
  if (from === to || to === 'text' || form.kind === 'text') return []
  const names: string[] = []
  // a kind with its own distribution options reads keys this list cannot name: it is not judged
  if (!hasDistributionOptions(to) && !(to in KIND_OPTIONS)) {
    const read = new Set<string>([
      ...optionsFor(to).filter((d) => d.home === 'options').map((d) => d.path[0]),
      // the older key an option also reads, and the logs panel's one key with no control
      ...optionsFor(to).flatMap((d) => (d.alsoRead?.home === 'options' ? [d.alsoRead.path[0]] : [])),
      ...(to === 'logs' ? ['allowDownload'] : []),
      'reduceOptions',
    ])
    for (const key of Object.keys(parseOptions(form.options) ?? {})) if (!read.has(key)) names.push(key)
  }
  if (Object.keys(form.custom).length > 0 && !optionsFor(to).some((d) => d.home === 'custom')) names.push('custom')
  return names
}
