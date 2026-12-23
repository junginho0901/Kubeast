import type { RouteNode } from '@/services/api/alertInbox'

// The Routing tab's reading of the store's answer: the route tree as rows, and the "Test labels" input as a request.
// Alertmanager's documented defaults for the three timings, which a route that sets none and has no parent that does takes.
const TIMING_DEFAULTS = { group_wait: '30s', group_interval: '5m', repeat_interval: '4h' } as const
type TimingKey = keyof typeof TIMING_DEFAULTS

export interface RouteRow {
  key: string
  depth: number
  node: RouteNode
  // the receiver and the grouping the route works with: its own, else the nearest parent's
  groupBy: string[]
  // the status gives the configuration rewritten, where a route's `group_by: []` is dropped: a route showing none under
  // one that groups inherits it or groups nothing, and the page cannot tell which
  groupByUnknown: boolean
  timings: Record<TimingKey, { value: string; from: 'own' | 'parent' | 'default' }>
}

type Inherited = { timings: RouteRow['timings'] }

const ROOT: Inherited = {
  timings: {
    group_wait: { value: TIMING_DEFAULTS.group_wait, from: 'default' },
    group_interval: { value: TIMING_DEFAULTS.group_interval, from: 'default' },
    repeat_interval: { value: TIMING_DEFAULTS.repeat_interval, from: 'default' },
  },
}

// The tree in the order Alertmanager tries it (a route's children in the order written), each with the values it
// takes from its parents. `limit` keeps a very large tree from drawing thousands of rows (the server stops at 500).
export function routeRows(root: RouteNode, limit = 500): RouteRow[] {
  const rows: RouteRow[] = []
  const walk = (node: RouteNode, depth: number, key: string, up: Inherited) => {
    if (rows.length >= limit) return
    const own = (k: TimingKey) => node[k]
    const timings = {} as RouteRow['timings']
    for (const k of Object.keys(TIMING_DEFAULTS) as TimingKey[]) {
      const v = own(k)
      timings[k] = v ? { value: v, from: 'own' } : { value: up.timings[k].value, from: up.timings[k].from === 'default' ? 'default' : 'parent' }
    }
    // both decided by the server: the grouping the route works with (an empty list is all in one group) and whether it is certain
    const groupBy = node.group_by ?? []
    const groupByUnknown = !!node.group_by_unknown
    rows.push({ key, depth, node, groupBy, groupByUnknown, timings })
    const children = node.routes ?? []
    for (let i = 0; i < children.length; i++) walk(children[i], depth + 1, `${key}.${i}`, { timings })
  }
  walk(root, 0, '0', ROOT)
  return rows
}

export interface RoutingTest {
  alertname: string
  labels: [string, string][]
}

// The "Test labels" input: the alert's name and one `name=value` per line. A line that is not a pair, or a name given
// twice, is said instead of sent. The first `=` splits the line, so a value may hold one.
export function routingTest(alertname: string, pairs: string): { test: RoutingTest } | { error: { line: string; why: 'pair' | 'twice' } } | { empty: true } {
  const name = alertname.trim()
  const labels: [string, string][] = []
  const seen = new Set<string>()
  for (const raw of pairs.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const at = line.indexOf('=')
    const k = at > 0 ? line.slice(0, at).trim() : ''
    if (!k) return { error: { line, why: 'pair' } }
    if (seen.has(k) || (k === 'alertname' && name)) return { error: { line, why: 'twice' } }
    seen.add(k)
    labels.push([k, line.slice(at + 1)])
  }
  if (!name && labels.length === 0) return { empty: true }
  return { test: { alertname: name, labels } }
}
