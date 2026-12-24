// The Profiles screen's named filters: the service, the pod and the labels typed once and saved under a name, so the same
// condition is not typed again. They live in this browser (localStorage, as the panel looks do) and are never sent anywhere;
// nothing is read from a store when one is saved or applied (applying only fills the fields, Run reads).

const KEY = 'kubeast.dashboards.profileFilters'

export const FILTER_PRESET_MAX = 20
export const FILTER_PRESET_NAME_MAX = 60
const VALUE_MAX = 200
const LABELS_MAX = 10

export interface FilterPreset {
  name: string
  service: string
  pod: string
  labels: string[]
}

export type FilterFields = Pick<FilterPreset, 'service' | 'pod' | 'labels'>

/** The part of localStorage these functions use, so a test hands in its own. */
export interface KV {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, VALUE_MAX) : '')

function clean(p: unknown): FilterPreset | null {
  if (!p || typeof p !== 'object') return null
  const r = p as Record<string, unknown>
  const name = text(r.name).trim().slice(0, FILTER_PRESET_NAME_MAX)
  if (!name) return null
  const labels = Array.isArray(r.labels) ? r.labels.filter((l): l is string => typeof l === 'string' && /^[A-Za-z_][A-Za-z0-9_]*=./.test(l)).map(text).slice(0, LABELS_MAX) : []
  return { name, service: text(r.service), pod: text(r.pod), labels }
}

/** The saved filters, in the order they were saved; whatever is not a filter in the browser's store is left out. */
export function readFilterPresets(store: KV): FilterPreset[] {
  try {
    const list: unknown = JSON.parse(store.getItem(KEY) ?? '[]')
    if (!Array.isArray(list)) return []
    return list.map(clean).filter((p): p is FilterPreset => p !== null).slice(0, FILTER_PRESET_MAX)
  } catch {
    return []
  }
}

export type FilterPresetOutcome = { ok: true; presets: FilterPreset[] } | { ok: false; why: 'name' | 'empty' | 'full' | 'storage' }

/** A filter saved under a name (one with that name is replaced); a blank name, nothing typed, or a full list refuses. */
export function saveFilterPreset(store: KV, name: string, fields: FilterFields): FilterPresetOutcome {
  const trimmed = name.trim().slice(0, FILTER_PRESET_NAME_MAX)
  if (!trimmed) return { ok: false, why: 'name' }
  const preset = clean({ name: trimmed, ...fields })
  if (!preset || (!preset.service && !preset.pod && preset.labels.length === 0)) return { ok: false, why: 'empty' }
  const rest = readFilterPresets(store).filter((p) => p.name !== trimmed)
  if (rest.length >= FILTER_PRESET_MAX) return { ok: false, why: 'full' }
  const presets = [...rest, preset]
  try {
    store.setItem(KEY, JSON.stringify(presets))
    return { ok: true, presets }
  } catch {
    return { ok: false, why: 'storage' }
  }
}

export function deleteFilterPreset(store: KV, name: string): FilterPreset[] {
  const presets = readFilterPresets(store).filter((p) => p.name !== name)
  try {
    store.setItem(KEY, JSON.stringify(presets))
  } catch {
    // the list stays as it was in the store; the screen shows what is left
  }
  return presets
}
