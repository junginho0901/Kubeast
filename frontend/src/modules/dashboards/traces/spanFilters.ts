import { optionsOf } from '../panels/common'
import type { Panel } from '../model'
import { attributeFilter } from './waterfall'
import type { WaterfallStart } from './TraceWaterfall'

// a value written as text or as a list of texts, without the empty ones
const texts = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && x !== '')

/**
 * Where a traces panel's waterfall starts, from the span filters its dashboard saved (`options.spanFilters`): the equal
 * conditions on the service, the span name and tags become the search words (all of them must be found), "matches only"
 * keeps the matching rows, and "critical path only" turns the critical path marking on. A value may be text or a list of
 * one text and holds the dashboard's variables (`write` writes them in, as Grafana's "supports variable interpolation"
 * says; none: the text as saved). The search is a words search, not Grafana's filter, so a condition that is not
 * "equals", a list of several values and a duration bound are listed as not applied. The option keys are not in Grafana's
 * published docs (it names the fields, not the JSON keys), so they are as this reader guessed them.
 */
export function waterfallStart(panel: Panel, write: (text: string) => string = (s) => s): WaterfallStart | undefined {
  const f = optionsOf(panel).spanFilters
  if (!f || typeof f !== 'object') return undefined
  const o = f as Record<string, unknown>
  const words: string[] = []
  const notApplied: string[] = []
  // the one value of an "equals" condition; anything else with a value is noted as not applied
  const read = (field: string, v: unknown, operator: unknown): string | undefined => {
    const values = texts(v).map((x) => write(x).trim()).filter(Boolean)
    const op = typeof operator === 'string' ? operator : '='
    if (values.length === 1 && op === '=') return values[0]
    if (values.length > 0) notApplied.push(`${field} ${op} ${values.join(', ')}`)
    return undefined
  }
  const service = read('serviceName', o.serviceName, o.serviceNameOperator)
  if (service) words.push(attributeFilter('service', service))
  const name = read('spanName', o.spanName, o.spanNameOperator)
  if (name) words.push(name.includes(' ') ? `"${name.replace(/"/g, '')}"` : name)
  if (Array.isArray(o.tags)) {
    o.tags.forEach((t, i) => {
      const k = t as Record<string, unknown>
      if (!k || typeof k.key !== 'string' || k.key === '') return
      const value = read(k.key, k.value, k.operator)
      if (!value) return
      if (i < 10) words.push(attributeFilter(k.key, value))
      else notApplied.push(`${k.key} = ${value}`)
    })
  }
  for (const [bound, operator] of [['from', '>'], ['to', '<']] as const) {
    for (const v of texts(o[bound])) notApplied.push(`duration ${typeof o[`${bound}Operator`] === 'string' ? o[`${bound}Operator`] : operator} ${write(v)}`)
  }
  const start: WaterfallStart = {}
  if (words.length > 0) start.query = words.join(' ')
  if (o.matchesOnly === true) start.matchesOnly = true
  if (o.criticalPathOnly === true) start.criticalPath = true
  if (notApplied.length > 0) start.notApplied = notApplied
  return Object.keys(start).length > 0 ? start : undefined
}
