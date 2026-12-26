// Correlations: from one field of a result (a pod, a namespace, a container, a service) to the query that reads the
// same thing in another store. Nothing here reads anything: a field is taken from the answer already on screen, a
// query is made only when the person picks it, and it is run in the split pane. A value that is not a plain name
// (a quote, a space, a bracket) is not offered, so a log line cannot write a query of its own.

import { PLAIN_LOG_NAMES, type LogNames } from '@/utils/logNames'
import { traceNamespaceKey } from '@/utils/traceNames'
import type { PanelResult } from '../panels/common'
import { traceRows } from '../traces/traceSearch'
import type { QueryStore } from './completion'

export type FieldName = 'namespace' | 'pod' | 'container' | 'service'

export interface Field {
  name: FieldName
  value: string
}

export interface Correlation {
  store: QueryStore
  expr: string
  kind: string
  // why this query cannot be run on this cluster
  why?: 'jaeger'
}

export const FIELDS_MAX = 6
const FIELD_NAMES: FieldName[] = ['namespace', 'pod', 'container', 'service']
const VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,252}$/

/** Whether a value is a plain name that may be written into a query. */
export const plainValue = (v: string): boolean => VALUE.test(v)

/** The fields of the answer on screen, at most FIELDS_MAX, in the order they first appear: a log line's namespace, pod and container, a series' labels, a trace's service. */
export function fieldsOf(result: PanelResult | null | undefined): Field[] {
  const out: Field[] = []
  const seen = new Set<string>()
  const add = (name: FieldName, value: string | undefined) => {
    if (out.length >= FIELDS_MAX || !value || !plainValue(value)) return
    const key = `${name}\u0000${value}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ name, value })
  }
  if (!result) return out
  for (const l of result.logs.slice(0, 50)) {
    add('namespace', l.namespace)
    add('pod', l.pod)
    add('container', l.container)
    add('service', l.service)
  }
  for (const f of result.frames.slice(0, 20)) for (const n of FIELD_NAMES) add(n, f.labels?.[n])
  for (const r of traceRows(result.traces ?? []).slice(0, 20)) add('service', r.service)
  return out
}

/**
 * The queries that read a field in the stores other than the one it came from, among those the page offers (a store the
 * cluster lacks or the person may not read is not offered, so it is not here). The log store is the cluster's own.
 */
export function correlationsFor(field: Field, from: QueryStore, offered: QueryStore[], names: LogNames = PLAIN_LOG_NAMES, traceNamespace?: string, jaeger?: boolean): Correlation[] {
  if (!plainValue(field.value)) return []
  const v = field.value
  const out: Correlation[] = []
  const has = (s: QueryStore) => s !== from && offered.includes(s)
  const logsOf = (s: QueryStore) => s === 'loki' || s === 'victorialogs'
  if (field.name !== 'service' && has('prometheus')) {
    const extra = field.name === 'container' ? '' : ',container!=""'
    out.push({ store: 'prometheus', expr: `sum by (pod) (rate(container_cpu_usage_seconds_total{${field.name}="${v}"${extra}}[5m]))`, kind: 'timeseries' })
  }
  const label = field.name === 'service' ? '' : names[field.name]
  for (const s of offered) {
    if (label && logsOf(s) && !logsOf(from) && has(s)) out.push({ store: s, expr: `{${label}="${v}"}`, kind: 'logs' })
  }
  if (has('tempo')) {
    const attr = field.name === 'service' ? 'resource.service.name' : field.name === 'pod' ? 'resource.k8s.pod.name' : field.name === 'namespace' ? traceNamespaceKey(traceNamespace) : ''
    // Jaeger answers a search only by service name (traces/jaeger_query.go)
    if (attr) out.push({ store: 'tempo', expr: `{ ${attr} = "${v}" }`, kind: 'table', ...(jaeger && field.name !== 'service' ? { why: 'jaeger' as const } : {}) })
  }
  return out
}
