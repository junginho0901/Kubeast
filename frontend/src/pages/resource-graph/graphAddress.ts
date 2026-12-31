import { ALL_EDGE_TYPES, ALL_KINDS, DEFAULT_KINDS, GROUP_BYS, type GroupBy } from './constants'

// What the graph keeps in the address, so a copied link opens the same graph. `view` (traffic) and "Expand all" are
// left out: a link must not start a Relay read, which is audited, or skip the confirmation of a large graph.
export interface GraphAddress {
  // null: not in the address (the page picks `default`); an empty list is a deliberate "none"
  namespaces: string[] | null
  // how many were chosen where that is more than the address holds: `namespaces` is null then
  namespacesNotKept?: number
  groupBy: GroupBy
  issues: boolean
  q: string
  related: boolean
  kinds: Set<string>
  edges: Set<string>
}

export const MAX_ADDRESS_NAMESPACES = 30
export const MAX_ADDRESS_QUERY = 100

const GROUPS = new Set<string>(GROUP_BYS.filter((g) => g !== 'none'))
type Key = 'namespace' | 'namespaces_over' | 'group' | 'status' | 'q' | 'related' | 'kinds' | 'edges'

const listOf = (raw: string) => raw.split(',').map((s) => s.trim()).filter(Boolean)

// the line kinds added after links were first written: a list without one draws it, unless it says `-<kind>`
const LATER_EDGES = ['tls']

function readEdges(raw: string | null): Set<string> {
  const set = knownSet(raw, ALL_EDGE_TYPES, new Set(ALL_EDGE_TYPES))
  if (set.size > 0) for (const k of LATER_EDGES) if (!listOf(raw ?? '').includes(`-${k}`)) set.add(k)
  return set
}

const writtenEdges = (edges: Set<string>) =>
  [...edges, ...(edges.size > 0 ? LATER_EDGES.filter((k) => !edges.has(k)).map((k) => `-${k}`) : [])].join(',')

// a list the address holds: absent is the default, an empty value is none, a value of names the page does not know is
// read as the default
function knownSet(raw: string | null, known: readonly string[], fallback: Set<string>): Set<string> {
  if (raw === null) return new Set(fallback)
  if (raw === '') return new Set()
  const ok = listOf(raw).filter((k) => known.includes(k))
  return ok.length > 0 ? new Set(ok) : new Set(fallback)
}

export function readAddress(p: URLSearchParams): GraphAddress {
  const ns = p.get('namespace')
  const names = ns === null ? null : listOf(ns).filter((n) => n.length <= 253)
  const group = p.get('group') ?? ''
  const tooMany = names !== null && names.length > MAX_ADDRESS_NAMESPACES
  const over = names === null ? Number(p.get('namespaces_over') ?? 0) : tooMany ? names.length : 0
  return {
    namespaces: names === null || tooMany ? null : [...new Set(names)],
    ...(Number.isInteger(over) && over > MAX_ADDRESS_NAMESPACES ? { namespacesNotKept: over } : {}),
    groupBy: GROUPS.has(group) ? (group as GroupBy) : 'none',
    issues: p.get('status') === 'issues',
    q: (p.get('q') ?? '').slice(0, MAX_ADDRESS_QUERY),
    related: p.get('related') === '1',
    kinds: knownSet(p.get('kinds'), ALL_KINDS, DEFAULT_KINDS),
    edges: readEdges(p.get('edges')),
  }
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((v) => b.has(v))

// writeAddress: a copy of the address with the graph's keys set to `a` (a key at its default is left out), every other
// key (the drawer's `detail`, the flow chips) kept. A key already there keeps its place, so an address that already says
// what `a` says comes back as it was.
export function writeAddress(prev: URLSearchParams, a: GraphAddress): URLSearchParams {
  const p = new URLSearchParams(prev)
  const put = (key: Key, value: string | null) => (value === null ? p.delete(key) : p.set(key, value))
  const namespaced = a.namespaces && a.namespaces.length <= MAX_ADDRESS_NAMESPACES && !(a.namespaces.length === 1 && a.namespaces[0] === 'default')
  put('namespace', namespaced ? a.namespaces!.join(',') : null)
  // with none chosen here the number the address came with stays, so a reload or a copy still says it
  const over = a.namespaces ? a.namespaces.length : a.namespacesNotKept ?? 0
  put('namespaces_over', over > MAX_ADDRESS_NAMESPACES ? String(over) : null)
  put('group', a.groupBy !== 'none' ? a.groupBy : null)
  put('status', a.issues ? 'issues' : null)
  put('q', a.q.trim() ? a.q.slice(0, MAX_ADDRESS_QUERY) : null)
  put('related', a.related ? '1' : null)
  put('kinds', sameSet(a.kinds, DEFAULT_KINDS) ? null : [...a.kinds].join(','))
  // an address that already says these lines is left as written
  if (!p.has('edges') || !sameSet(readEdges(p.get('edges')), a.edges)) put('edges', sameSet(a.edges, new Set(ALL_EDGE_TYPES)) ? null : writtenEdges(a.edges))
  return p
}

const withoutDrawer = (search: string): string => {
  const p = new URLSearchParams(search)
  p.delete('detail')
  p.delete('detailApi')
  return p.toString()
}

/**
 * What the page does with the address it sees now. `own` holds the addresses the page wrote and has not seen come back,
 * `adopted` the address its choices were last taken from. An address the page wrote itself is let by and becomes the
 * one the choices stand for: a link to the address the page started from, pressed after the person changed the choices,
 * is then another address and is taken in.
 */
export function addressStep(own: string[], adopted: string, now: string): { own: string[]; adopted: string; adopt: boolean } {
  const at = own.indexOf(now)
  if (at >= 0) return { own: own.slice(at + 1), adopted: now, adopt: false }
  if (now === adopted) return { own, adopted, adopt: false }
  // The drawer's keys are the drawer's: opening or closing a box changes them and nothing the graph keeps. Taking such an
  // address in would read the address again, and a choice the address cannot hold (more namespaces than MAX_ADDRESS_NAMESPACES)
  // would become `default`.
  if (withoutDrawer(now) === withoutDrawer(adopted)) return { own, adopted: now, adopt: false }
  return { own: [], adopted: now, adopt: true }
}
