// What a person carries between panels and dashboards by hand: a panel's look (copy and paste a style, named presets) and
// a whole panel to another dashboard. All of it is the browser's own (localStorage), never sent anywhere, and holds no
// value read from a cluster: a style is the unit, thresholds, colours and options of a kind; a copied panel is its
// document (queries as written).

import type { FieldConfig, Panel } from '../model'

/** The part of localStorage these functions use, so a test hands in its own. */
export type KV = Pick<Storage, 'getItem' | 'setItem'>

const STYLE_KEY = 'kubeast.dashboards.styleClipboard'
const PRESETS_KEY = 'kubeast.dashboards.stylePresets'
const PANEL_KEY = 'kubeast.dashboards.panelClipboard'

export const PRESET_MAX = 20
export const PRESET_NAME_MAX = 60

export interface PanelStyle {
  kind: string
  fieldDefaults?: FieldConfig
  options?: Record<string, unknown>
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

// what stays with the panel it is on: its own name for the field and its links, and a text panel's words
const OWN_FIELDS = ['displayName', 'links'] as const
const OWN_OPTIONS = ['content'] as const

/** A panel's look: its field defaults without the panel's own name and links, and its options without a text panel's content. */
export function styleOf(panel: Panel): PanelStyle {
  const out: PanelStyle = { kind: panel.kind }
  if (panel.fieldDefaults) {
    const f = clone(panel.fieldDefaults) as Record<string, unknown>
    for (const k of OWN_FIELDS) delete f[k]
    if (Object.keys(f).length > 0) out.fieldDefaults = f as FieldConfig
  }
  if (panel.options) {
    const o = clone(panel.options)
    for (const k of OWN_OPTIONS) delete o[k]
    if (Object.keys(o).length > 0) out.options = o
  }
  return out
}

/** The panel with a style written over its look: the field defaults always (its own name and links kept), the options only when the kinds are the same. */
export function withStyle(target: Panel, style: PanelStyle): Panel {
  const out = clone(target)
  const keep = Object.fromEntries(OWN_FIELDS.flatMap((k) => (target.fieldDefaults?.[k] === undefined ? [] : [[k, clone(target.fieldDefaults[k])]])))
  const next = { ...(style.fieldDefaults ? clone(style.fieldDefaults) : {}), ...keep }
  if (Object.keys(next).length > 0) out.fieldDefaults = next as FieldConfig
  else delete out.fieldDefaults
  if (style.kind === target.kind && style.options) {
    const own = Object.fromEntries(OWN_OPTIONS.flatMap((k) => (target.options?.[k] === undefined ? [] : [[k, clone(target.options[k])]])))
    out.options = { ...clone(style.options), ...own }
  }
  return out
}

function readJSON<T>(store: KV, key: string): T | null {
  try {
    const raw = store.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function write(store: KV, key: string, value: unknown): boolean {
  try {
    store.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

const isStyle = (v: unknown): v is PanelStyle => !!v && typeof v === 'object' && typeof (v as PanelStyle).kind === 'string'

export const readStyle = (store: KV): PanelStyle | null => {
  const s = readJSON<unknown>(store, STYLE_KEY)
  return isStyle(s) ? s : null
}
export const writeStyle = (store: KV, style: PanelStyle): boolean => write(store, STYLE_KEY, style)

export interface StylePreset {
  name: string
  style: PanelStyle
}

export function readPresets(store: KV): StylePreset[] {
  const list = readJSON<unknown>(store, PRESETS_KEY)
  if (!Array.isArray(list)) return []
  return list.filter((p): p is StylePreset => !!p && typeof p.name === 'string' && isStyle(p.style)).slice(0, PRESET_MAX)
}

export type PresetOutcome = { ok: true; presets: StylePreset[] } | { ok: false; why: 'name' | 'full' | 'storage' }

/** A preset saved under a name (one with the name is replaced); a blank name, or a list that is full, refuses. */
export function savePreset(store: KV, name: string, style: PanelStyle): PresetOutcome {
  const trimmed = name.trim().slice(0, PRESET_NAME_MAX)
  if (!trimmed) return { ok: false, why: 'name' }
  const rest = readPresets(store).filter((p) => p.name !== trimmed)
  if (rest.length >= PRESET_MAX) return { ok: false, why: 'full' }
  const presets = [...rest, { name: trimmed, style: clone(style) }]
  return write(store, PRESETS_KEY, presets) ? { ok: true, presets } : { ok: false, why: 'storage' }
}

export function deletePreset(store: KV, name: string): StylePreset[] {
  const presets = readPresets(store).filter((p) => p.name !== name)
  write(store, PRESETS_KEY, presets)
  return presets
}

export interface PanelClip {
  panel: Panel
  // the dashboard it was copied from, by title
  from: string
}

export const readPanelClip = (store: KV): PanelClip | null => {
  const c = readJSON<PanelClip>(store, PANEL_KEY)
  return c && typeof c.from === 'string' && c.panel && typeof c.panel.kind === 'string' ? c : null
}
export const writePanelClip = (store: KV, panel: Panel, from: string): boolean => write(store, PANEL_KEY, { panel: clone(panel), from })

const VARIABLE_REF = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/g
// variables every dashboard has by itself
const BUILT_IN = new Set(['__interval', '__interval_ms', '__rate_interval', '__range', '__range_s', '__range_ms', '__from', '__to', '__dashboard', '__user', '__name', '__org', '__timeFilter'])

/**
 * The copied panel as the other dashboard takes it: a repeat or a show rule that names a variable it does not have is left
 * out (the service refuses a rule on a variable that is not there), and the variables its queries and titles name that are
 * missing are listed for the person, who adds them or edits the queries.
 */
export function panelForPaste(panel: Panel, have: string[]): { panel: Panel; dropped: string[]; missing: string[] } {
  const out = clone(panel)
  const dropped: string[] = []
  if (out.repeat?.variable && !have.includes(out.repeat.variable)) {
    delete out.repeat
    dropped.push('repeat')
  }
  if (out.show?.conditions.some((c) => c.kind === 'variable' && c.variable && !have.includes(c.variable))) {
    delete out.show
    dropped.push('show')
  }
  return { panel: out, dropped, missing: missingVariables(out, have) }
}

/** The variables a copied panel names (in its queries, titles, repeat and show rule) that the other dashboard does not have. */
export function missingVariables(panel: Panel, have: string[]): string[] {
  const names = new Set<string>()
  const scan = (text: string | undefined) => {
    for (const m of (text ?? '').matchAll(VARIABLE_REF)) if (!BUILT_IN.has(m[1])) names.add(m[1])
  }
  scan(panel.title)
  scan(panel.description)
  for (const q of panel.queries ?? []) scan(q.expr)
  if (panel.repeat?.variable) names.add(panel.repeat.variable)
  for (const c of panel.show?.conditions ?? []) if (c.kind === 'variable' && c.variable) names.add(c.variable)
  return [...names].filter((n) => !have.includes(n)).sort()
}
