// The panel's overrides as rows the editor changes: which series (by name, by names, by pattern, by query or by value), and the
// settings a series can take (unit, decimals, display name, min, max, fixed colour, the series its area is filled down to, where
// it is hidden from, its transform, its links and its value mappings). Whatever else an override sets, and a matcher the rows
// cannot say, stays as it came, so editing a row changes only the keys it shows.

import type { Override } from '../model'
import { tokenOfGrafanaColor } from '../format'
import { mappingRows, mappingsOf, type MappingRow } from './draft'

export const MATCHERS = ['byName', 'byNames', 'byRegexp', 'byRefId', 'byValue'] as const
export type MatcherKind = (typeof MATCHERS)[number]

/** The settings an override row writes, with the key each has in an override's `set`. */
export const OVERRIDE_KEYS = ['unit', 'decimals', 'displayName', 'min', 'max', 'color', 'custom.fillBelowTo', 'custom.hideFrom', 'custom.transform', 'links', 'mappings', 'custom.hidden', 'custom.inspect'] as const

/** The comparisons a value matcher makes (common.ts COMPARES). */
export const VALUE_OPS = ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'] as const

export interface OverrideLinkRow {
  title: string
  url: string
  newTab: boolean
  oneClick: boolean
}

export interface OverrideRow {
  kind: string
  // by name, pattern or query: the text; by names: the names, one to a line; by value: the number compared with
  value: string
  // by names: include the names or leave them out; by value: the calculation of the series and the comparison made with `value`
  mode: 'include' | 'exclude'
  reducer: string
  op: string
  unit: string
  decimals: string
  displayName: string
  min: string
  max: string
  // a series colour or state token, written as Grafana's fixed colour; empty keeps the series' own
  color: string
  // the display name of the series this one's area is filled down to (custom.fillBelowTo); empty fills to the panel's own choice
  fillBelowTo: string
  // custom.hideFrom: the series left out of the drawing, the tooltip and the legend
  hideViz: boolean
  hideTooltip: boolean
  hideLegend: boolean
  // custom.transform: '' keeps the values, negative-Y draws them below the axis, constant draws the first value as a level line
  transform: '' | 'negative-Y' | 'constant'
  links: OverrideLinkRow[]
  // a table column's own: custom.hidden leaves the column out, custom.inspect adds a button that shows the whole value
  hideColumn: boolean
  inspect: boolean
  // the override's value mappings as the editor's rows, kept as typed (the mappings the rows cannot say stay in `base`)
  mappings: MappingRow[]
  // the override as it was read: what the row does not show is written back from it; none for a new row
  base?: Override
}

export const editableMatcher = (kind: string): kind is MatcherKind => (MATCHERS as readonly string[]).includes(kind)

const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const bag = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** The names of a by-names matcher as the editor's text: one to a line. */
const namesText = (names: unknown[]): string => names.filter((n): n is string => typeof n === 'string').join('\n')

const linkRows = (raw: unknown): OverrideLinkRow[] =>
  (Array.isArray(raw) ? raw : []).flatMap((l) => {
    const o = bag(l)
    return typeof o.url === 'string' ? [{ title: text(o.title), url: o.url, newTab: o.targetBlank === true, oneClick: o.oneClick === true }] : []
  })

const writtenLinks = (rows: OverrideLinkRow[]): unknown[] =>
  rows.filter((l) => l.url.trim() !== '').map((l) => ({ ...(l.title.trim() ? { title: l.title.trim() } : {}), url: l.url.trim(), ...(l.newTab ? { targetBlank: true } : {}), ...(l.oneClick ? { oneClick: true } : {}) }))

export function overrideRows(overrides: Override[] | undefined): OverrideRow[] {
  return (overrides ?? []).map((o) => {
    const set = o.set ?? {}
    const c = set.color as { mode?: string; fixedColor?: string } | undefined
    const mv = bag(o.matcher.value)
    const hide = bag(set['custom.hideFrom'])
    const transform = set['custom.transform']
    return {
      kind: o.matcher.kind,
      value: o.matcher.kind === 'byNames' ? (Array.isArray(mv.names) ? namesText(mv.names) : '') : o.matcher.kind === 'byValue' ? text(mv.value) : text(o.matcher.value),
      mode: o.matcher.kind === 'byNames' && mv.mode === 'exclude' ? 'exclude' : 'include',
      reducer: o.matcher.kind === 'byValue' && typeof mv.reducer === 'string' ? mv.reducer : 'lastNotNull',
      op: o.matcher.kind === 'byValue' && typeof mv.op === 'string' ? mv.op : 'gt',
      unit: text(set.unit),
      decimals: text(set.decimals),
      displayName: text(set.displayName),
      min: text(set.min),
      max: text(set.max),
      color: c?.mode === 'fixed' && c.fixedColor ? tokenOfGrafanaColor(c.fixedColor) : '',
      fillBelowTo: text(set['custom.fillBelowTo']),
      hideViz: hide.viz === true,
      hideTooltip: hide.tooltip === true,
      hideLegend: hide.legend === true,
      transform: transform === 'negative-Y' || transform === 'constant' ? transform : '',
      links: linkRows(set.links),
      hideColumn: set['custom.hidden'] === true,
      inspect: set['custom.inspect'] === true,
      mappings: mappingRows(Array.isArray(set.mappings) ? set.mappings : undefined),
      base: o,
    }
  })
}

export function blankOverride(): OverrideRow {
  return {
    kind: 'byName', value: '', mode: 'include', reducer: 'lastNotNull', op: 'gt', unit: '', decimals: '', displayName: '', min: '', max: '', color: '', fillBelowTo: '',
    hideViz: false, hideTooltip: false, hideLegend: false, transform: '', links: [], hideColumn: false, inspect: false, mappings: [],
  }
}

const number = (s: string): number | undefined => {
  const t = s.trim()
  if (t === '') return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

/** The matcher a row says: the kind and its value, keeping the other keys of the matcher it was read from while the kind is the same. */
function matcherOf(row: OverrideRow): Override['matcher'] {
  const same = row.base && row.base.matcher.kind === row.kind
  const was = same ? bag(row.base?.matcher.value) : {}
  const rest = row.base ? Object.fromEntries(Object.entries(row.base.matcher).filter(([k]) => k !== 'kind' && k !== 'value')) : {}
  if (row.kind === 'byNames') {
    // a series name may hold a comma (`up{instance="a:9100", job="node"}`), so the names stand one to a line, and a text left as it was read writes the list it was read from
    const was0 = Array.isArray(was.names) ? was.names : []
    const names = row.value === namesText(was0) ? was0 : row.value.split('\n').map((n) => n.trim()).filter(Boolean)
    return { ...rest, kind: row.kind, value: { ...was, mode: row.mode, names } }
  }
  if (row.kind === 'byValue') return { ...rest, kind: row.kind, value: { ...was, reducer: row.reducer, op: row.op, value: number(row.value) ?? row.value } }
  return { ...rest, kind: row.kind, value: row.value }
}

/** The override a row says: its base with the keys written from the row (a key left empty is taken out). */
export function overrideOf(given: OverrideRow): Override {
  if (given.base && JSON.stringify(overrideRows([given.base])[0]) === JSON.stringify({ ...given, base: given.base })) return given.base
  if (given.base && !editableMatcher(given.base.matcher.kind)) return given.base
  // a row made before the fields of hiding, transform, links and mappings existed has none of them: it keeps what its override holds
  const read = given.base ? overrideRows([given.base])[0] : blankOverride()
  const row: OverrideRow = { ...blankOverride(), ...read, ...given }
  const set: Record<string, unknown> = { ...(row.base?.set ?? {}) }
  const put = (key: string, v: unknown) => {
    if (v === undefined || v === '') delete set[key]
    else set[key] = v
  }
  put('unit', row.unit.trim())
  put('decimals', number(row.decimals))
  put('displayName', row.displayName)
  put('min', number(row.min))
  put('max', number(row.max))
  put('custom.fillBelowTo', row.fillBelowTo.trim())
  put('custom.transform', row.transform)
  // Grafana writes the three places together; one that stays off is written false beside the ones that are on
  const was = overrideRows(row.base ? [row.base] : [])[0]
  if (!was || was.hideViz !== row.hideViz || was.hideTooltip !== row.hideTooltip || was.hideLegend !== row.hideLegend) {
    if (row.hideViz || row.hideTooltip || row.hideLegend) set['custom.hideFrom'] = { ...bag(set['custom.hideFrom']), legend: row.hideLegend, tooltip: row.hideTooltip, viz: row.hideViz }
    else delete set['custom.hideFrom']
  }
  if (JSON.stringify(row.links) !== JSON.stringify(was?.links ?? [])) {
    const links = writtenLinks(row.links)
    if (links.length > 0) set.links = links
    else delete set.links
  }
  // a switch written only while it is on, and only when the row changed it (a false an import wrote stays)
  if (row.hideColumn !== (was?.hideColumn ?? false)) {
    if (row.hideColumn) set['custom.hidden'] = true
    else delete set['custom.hidden']
  }
  if (row.inspect !== (was?.inspect ?? false)) {
    if (row.inspect) set['custom.inspect'] = true
    else delete set['custom.inspect']
  }
  if (JSON.stringify(row.mappings) !== JSON.stringify(was?.mappings ?? [])) {
    const written = mappingsOf(Array.isArray(row.base?.set.mappings) ? (row.base?.set.mappings as unknown[]) : undefined, row.mappings)
    if (written.length > 0) set.mappings = written
    else delete set.mappings
  }
  // the colour is written only when the row's differs from the one it was read as: "red" stays "red"
  const wasColor = was?.color ?? ''
  if (row.color !== wasColor) {
    if (row.color) set.color = { mode: 'fixed', fixedColor: row.color }
    else if ((set.color as { mode?: string } | undefined)?.mode === 'fixed') delete set.color
  }
  return { matcher: matcherOf(row), set }
}

/** The overrides written from the rows; the original array when no row changed. */
export function overridesOf(original: Override[] | undefined, rows: OverrideRow[]): Override[] | undefined {
  const next = rows.map(overrideOf)
  if (JSON.stringify(next) === JSON.stringify(original ?? [])) return original
  return next.length > 0 ? next : undefined
}

type Code = 'required' | 'regexp' | 'number' | 'decimalsMax'

/** The rows that name a pattern that is not a regular expression, no series at all, or a value that is not a number. */
export function overrideProblems(rows: OverrideRow[]): { field: string; code: Code }[] {
  const out: { field: string; code: Code }[] = []
  rows.forEach((r, i) => {
    if (!editableMatcher(r.kind)) return
    if (r.value.trim() === '') out.push({ field: `overrides.${i}.value`, code: 'required' })
    else if (r.kind === 'byRegexp') {
      try {
        new RegExp(r.value)
      } catch {
        out.push({ field: `overrides.${i}.value`, code: 'regexp' })
      }
    } else if (r.kind === 'byValue' && number(r.value) === undefined) out.push({ field: `overrides.${i}.value`, code: 'number' })
    for (const k of ['decimals', 'min', 'max'] as const) if (r[k].trim() !== '' && number(r[k]) === undefined) out.push({ field: `overrides.${i}.${k}`, code: 'number' })
    const d = number(r.decimals)
    if (d !== undefined && (!Number.isInteger(d) || d < 0 || d > 15)) out.push({ field: `overrides.${i}.decimals`, code: 'decimalsMax' })
  })
  return out
}
