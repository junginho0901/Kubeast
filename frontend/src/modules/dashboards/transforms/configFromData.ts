// Config from query results: the values of one query (the config query) become the field settings — Min, Max, Unit,
// Decimals, Thresholds — of the number fields of the other queries, written from the transformation's public description.
// The config table is not part of the result; the settings ride on each field's `config`, which the panel reads after the
// panel's own overrides (the config wins, as in the description).

import { calc, isReducer } from './reducers'
import { stringToJsRegex, testRe } from './pattern'
import type { Op } from './shape'
import { fieldName, isNumber, namedBy, pointValues, type Field, type FieldSettings, type Table } from './types'

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** The query that holds the settings; Grafana's default name is "config". */
export const configRefIdOf = (o: Record<string, unknown>): string => (typeof o.configRefId === 'string' && o.configRefId ? o.configRefId : 'config')

// the setting each handler key writes; threshold1 is every row of a field as one step
export const CONFIG_KEYS = ['min', 'max', 'unit', 'decimals', 'noValue', 'threshold1'] as const
type Key = (typeof CONFIG_KEYS)[number]
export const isConfigKey = (k: string): k is Key => (CONFIG_KEYS as readonly string[]).includes(k)

export interface Mapping { field: string; key: Key; reducer: string; color: string }

// every table the config query gave (a series-format query gives one table a series): a field's values run through all of them
const valuesOf = (configs: Table[], name: string): unknown[] => configs.flatMap((t) => t.fields.filter((f) => namedBy(f, name)).flatMap((f) => pointValues(f)))
const hasField = (configs: Table[], name: string): boolean => configs.some((t) => t.fields.some((f) => namedBy(f, name)))

function mappingsOf(configs: Table[], o: Record<string, unknown>): Mapping[] {
  const given = Array.isArray(o.mappings) ? o.mappings : []
  const out: Mapping[] = []
  for (const m of given) {
    const r = rec(m)
    const key = typeof r.handlerKey === 'string' ? r.handlerKey : ''
    const field = typeof r.fieldName === 'string' ? r.fieldName : ''
    const reducer = typeof r.reducerId === 'string' && isReducer(r.reducerId) ? r.reducerId : 'lastNotNull'
    const color = rec(rec(r.handlerArguments).threshold).color
    if (isConfigKey(key) && field && hasField(configs, field)) out.push({ field, key, reducer, color: typeof color === 'string' && color ? color : 'red' })
  }
  if (out.length > 0 || given.length > 0) return out
  // no mapping given: a field named min, max, unit or decimals (any case) is used as that
  const names = [...new Set(configs.flatMap((t) => t.fields.map(fieldName)))]
  for (const n of names) {
    const key = n.toLowerCase()
    if (isConfigKey(key) && key !== 'threshold1') out.push({ field: n, key, reducer: 'lastNotNull', color: 'red' })
  }
  return out
}

export function settingsOf(configs: Table[], maps: Mapping[]): FieldSettings {
  const s: FieldSettings = {}
  const steps: { value: number; color: string }[] = []
  for (const m of maps) {
    const values = valuesOf(configs, m.field)
    if (m.key === 'threshold1') {
      // a mapping is one step: its value (the reducer's, the last by default) at its colour
      const v = calc(m.reducer, values)
      if (isNumber(v)) steps.push({ value: v, color: m.color })
      continue
    }
    const v = calc(m.reducer, values)
    if (m.key === 'unit' || m.key === 'noValue') {
      const text = [...values].reverse().find((x) => typeof x === 'string' && x !== '')
      if (typeof text === 'string') s[m.key] = text
    } else if (isNumber(v)) s[m.key] = v
  }
  if (steps.length > 0) s.thresholds = { mode: 'absolute', steps: [{ value: null, color: 'green' }, ...steps.sort((a, b) => a.value - b.value)] }
  return s
}

/** The ways to say which fields take the settings: a field type (the default, number), a field name pattern, or a query. */
export const APPLY_TO_IDS = ['byType', 'byName', 'byFrameRefID']

// whether a field takes the settings: "Apply to" a field type (number by default), the fields whose name matches, or the fields of a query
function appliesTo(o: Record<string, unknown>): ((t: Table, f: Field) => boolean) | null {
  const a = rec(o.applyTo)
  if (a.id !== undefined && !APPLY_TO_IDS.includes(String(a.id))) return null
  if (a.id === 'byName' || a.id === 'byFrameRefID') {
    const re = typeof a.options === 'string' ? stringToJsRegex(a.options) : null
    if (!re) return null
    return a.id === 'byName' ? (_t, f) => testRe(re, fieldName(f)) : (t, f) => f.type === 'number' && testRe(re, t.refId ?? '')
  }
  const type = typeof a.options === 'string' && a.options ? a.options : 'number'
  return (_t, f) => f.type === type
}

/** Whether the step can run: the config query is among the tables and "Apply to" is a way this reads. */
export const canRunConfig = (o: Record<string, unknown>, tables: Table[]): boolean => appliesTo(o) !== null && tables.some((t) => t.refId === configRefIdOf(o))

export const configFromData: Op = (tables, o) => {
  const refId = configRefIdOf(o)
  const configs = tables.filter((t) => t.refId === refId)
  const takes = appliesTo(o)
  if (configs.length === 0 || !takes) return tables
  const settings = settingsOf(configs, mappingsOf(configs, o))
  const rest = tables.filter((t) => t.refId !== refId)
  if (new Set(configs.flatMap((t) => t.fields.filter((f) => f.clusterColumn).flatMap((f) => f.values))).size > 1) return rest
  if (Object.keys(settings).length === 0) return rest
  return rest.map((t) => ({ ...t, fields: t.fields.map((f) => (takes(t, f) ? { ...f, config: { ...f.config, ...settings } } : f)) }))
}
