import { optionsOf } from '../panels/common'
import type { Panel } from '../model'
import { attributeFilter } from './waterfall'
import type { WaterfallStart } from './TraceWaterfall'

// a value written as text or as a list of exactly one text; '' and anything else is none
const one = (v: unknown): string | undefined => {
  if (typeof v === 'string') return v !== '' ? v : undefined
  return Array.isArray(v) && v.length === 1 && typeof v[0] === 'string' && v[0] !== '' ? v[0] : undefined
}

/**
 * Where a traces panel's waterfall starts, from the span filters its dashboard saved (`options.spanFilters`): the equal
 * conditions on the service, the span name and tags become the search words (all of them must be found), "matches only"
 * keeps the matching rows, and "critical path only" turns the critical path marking on. A value may be text or a list of
 * one text and holds the dashboard's variables (`write` writes them in, as Grafana's "supports variable interpolation"
 * says; none: the text as saved). A condition that is not "equals" and a list of several values are not read: the search
 * is a words search, not Grafana's filter, so those are left out. The option keys are not in Grafana's published docs
 * (it names the fields, not the JSON keys), so they are as this reader guessed them.
 */
export function waterfallStart(panel: Panel, write: (text: string) => string = (s) => s): WaterfallStart | undefined {
  const f = optionsOf(panel).spanFilters
  if (!f || typeof f !== 'object') return undefined
  const o = f as Record<string, unknown>
  const value = (v: unknown): string | undefined => {
    const raw = one(v)
    const text = raw === undefined ? undefined : write(raw).trim()
    return text ? text : undefined
  }
  const words: string[] = []
  const service = value(o.serviceName)
  if (service && (o.serviceNameOperator === undefined || o.serviceNameOperator === '=')) words.push(attributeFilter('service', service))
  const name = value(o.spanName)
  if (name && (o.spanNameOperator === undefined || o.spanNameOperator === '=')) words.push(name.includes(' ') ? `"${name.replace(/"/g, '')}"` : name)
  if (Array.isArray(o.tags)) {
    for (const t of o.tags.slice(0, 10)) {
      const k = t as Record<string, unknown>
      const tagValue = k ? value(k.value) : undefined
      if (k && typeof k.key === 'string' && k.key !== '' && tagValue && (k.operator === undefined || k.operator === '=')) words.push(attributeFilter(k.key, tagValue))
    }
  }
  const start: WaterfallStart = {}
  if (words.length > 0) start.query = words.join(' ')
  if (o.matchesOnly === true) start.matchesOnly = true
  if (o.criticalPathOnly === true) start.criticalPath = true
  return Object.keys(start).length > 0 ? start : undefined
}
