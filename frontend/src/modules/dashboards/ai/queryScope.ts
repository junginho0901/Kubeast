// What the two query tasks send beside the query, so the server can hold an answer to the cluster: the namespaces the
// person can see (checked by code; the model is told only those the person's words hold), the label a store names them
// by, and the other kinds of store the cluster has connected.
import type { QueryClient } from '@tanstack/react-query'

import { client } from '@/services/api/client'
import { toCluster } from '@/services/api/toCluster'
import { signalOfStore, type ObsSources } from '@/utils/obsSources'
import { PLAIN_ATTRIBUTE, traceNamespaceKey } from '@/utils/traceNames'
import type { QueryStore } from '../explore/completion'
import { storesOffered } from '../explore/explorePanel'
import { namesIn } from '../explore/metricChips'

/** The most namespace names one press sends; past it the list is said to be cut. */
export const NAMESPACES_MAX = 500

export type StoreSignal = 'metrics' | 'logs' | 'traces'

export interface QueryScope {
  // left out when the list could not be read: the server then says nothing is missing
  namespaces?: string[]
  namespaces_truncated?: boolean
  namespace_label: string
  // left out while it is not known what else can be asked (an answer not in yet)
  other_stores?: StoreSignal[]
}

/** The most bytes of namespace names one press sends. */
export const NAMESPACE_BYTES_MAX = 16 * 1024
const LIST_MS = 60_000
// the list is read beside the other names of a press, and waited for this long at most
const READ_MS = 4_000

type Reader = Pick<QueryClient, 'fetchQuery' | 'getQueryData'> & Partial<Pick<QueryClient, 'getQueryState'>>

/** The namespaces of a cluster the person can see: the list a screen already holds when it is under a minute old, else one
 *  read kept a minute. Throws why it could not be read. */
export async function readNamespaceList(queryClient: Reader, cluster: string): Promise<string[]> {
  const key = ['dashboards', 'servicemap', 'namespaces', cluster]
  const at = queryClient.getQueryState?.(key)?.dataUpdatedAt
  const rows = (at === undefined || Date.now() - at < LIST_MS ? queryClient.getQueryData<{ name: string }[]>(key) : undefined)
    ?? await queryClient.fetchQuery({
      queryKey: ['dashboards', 'ai', 'namespaces', cluster],
      queryFn: async () => (await client.get<{ name: string }[]>('/cluster/namespaces', { params: { ...toCluster(cluster)?.params, names_only: 1 }, listStatus: false, timeout: READ_MS })).data,
      staleTime: LIST_MS,
      retry: false,
    })
  if (!Array.isArray(rows)) throw new Error('no list')
  return rows.map((r) => r.name).filter(Boolean)
}

/** readNamespaceList, null when it could not be read. */
export async function readNamespaces(queryClient: Reader, cluster: string): Promise<string[] | null> {
  try {
    return await readNamespaceList(queryClient, cluster)
  } catch {
    return null
  }
}

/** The names that fit one request: NAMESPACES_MAX of them and NAMESPACE_BYTES_MAX bytes at most. */
function sentOf(names: string[]): string[] {
  const out: string[] = []
  let bytes = 0
  for (const name of names.slice(0, NAMESPACES_MAX)) {
    bytes += new TextEncoder().encode(name).length + 3
    if (bytes > NAMESPACE_BYTES_MAX) break
    out.push(name)
  }
  return out
}

/** The names the server could not check against the cut list, looked up in the whole list: `missing` are not in it,
 *  `unknown` could not be looked up. */
export async function checkUnchecked(queryClient: Reader, cluster: string, unchecked: string[]): Promise<{ missing: string[]; unknown: string[] }> {
  const all = await readNamespaces(queryClient, cluster)
  if (!all) return { missing: [], unknown: unchecked }
  const have = new Set(all)
  return { missing: unchecked.filter((n) => !have.has(n)), unknown: [] }
}

/** Whether a query picks a namespace by name (not only groups by it). */
export function readsNamespace(expr: string, label = ''): boolean {
  const names = ['namespace\\w*(?:\\.name)?', ...(label ? [`(?<![\\w.])${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`] : [])]
  return new RegExp(`(?:${names.join('|')})["']?\\s*(?:(?:=~|!~|!=|:=|=|:)\\s*["']?[^\\s"'|,(){}]|in\\s*\\()`, 'i').test(expr)
}

/** The kinds of data, other than the store's own, that the person can ask for here; undefined while that is not known. */
export function otherSignals(obs: ObsSources, store: QueryStore): StoreSignal[] | undefined {
  if (obs.write === 'unknown' || [obs.metrics, obs.logs, obs.traces].some((s) => s.state === 'unknown')) return undefined
  const own = signalOfStore(store)
  return [...new Set(storesOffered(obs).map((s) => signalOfStore(s) as StoreSignal))].filter((s) => s !== own)
}

/** The store of a kind on this cluster, as storesOffered names it. */
export const storeOfSignal = (obs: ObsSources, signal: StoreSignal): QueryStore | undefined => storesOffered(obs).find((s) => signalOfStore(s) === signal)

/** The attribute a trace query filters a namespace by here, as the server says it; undefined where it says none. */
export function traceNamespaceAttribute(obs: ObsSources, store: QueryStore): string | undefined {
  const said = obs.traces.namespaceAttribute
  return store === 'tempo' && said && PLAIN_ATTRIBUTE.test(said) ? traceNamespaceKey(said) : undefined
}

/** The namespaces the words name, where a trace query written for them picks no namespace. */
export function traceNamespaceLeft(words: string, namespaces: readonly string[] | undefined, expr: string, attribute?: string, grant?: readonly string[]): string[] {
  if (!namespaces || readsNamespace(expr, attribute)) return []
  const only = grant?.length === 1 ? grant[0] : undefined // the server reads a grant of one namespace narrowed to it
  return namesIn(words, namespaces).filter((name) => name !== only && !otherThing(words, name))
}

// what a name that is no namespace is called: written before it (`app shop`), or after it (`shop app`). `shop pods` says
// the pods of a namespace, so only an app and a service count after it
const CALLED_BEFORE = /(?:^|[^\w-])(?:app|application|service|workload|deployment|container|pod|queue|앱|애플리케이션|서비스|워크로드|디플로이먼트|컨테이너|파드|큐)\s+$/i
const CALLED_AFTER = /^\s*(?:(?:services?|app|application)\b|서비스|앱|애플리케이션)/i

// Whether a name is written as something else than a namespace: an app or a service (`the shop service`, `app shop`,
// `shop 서비스`), a part of a path (`/api/orders`) or a describing word (`the default timeout`). Each place it is written
// has to be one of these.
function otherThing(words: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const places = [...words.matchAll(new RegExp(`(?<![a-z0-9_.-])${escaped}(?![a-z0-9_-]|\\.[a-z0-9])`, 'gi'))]
  return places.every((m) => {
    const before = words.slice(Math.max(0, m.index - 16), m.index)
    const after = words.slice(m.index + m[0].length, m.index + m[0].length + 24)
    return before.endsWith('/') || after.startsWith('/') || CALLED_BEFORE.test(before) || CALLED_AFTER.test(after) || (/\bthe\s+$/i.test(before) && /^\s+(?!(?:namespace|ns|in|and|or)\b)[a-z]/i.test(after))
  })
}

/** `labelStore` is the store whose namespace label is sent, where it is not the one the press is led by. */
export async function queryScope(queryClient: Reader, cluster: string, obs: ObsSources, store: QueryStore, labelStore: QueryStore = store): Promise<QueryScope> {
  const names = await readNamespaces(queryClient, cluster)
  const others = otherSignals(obs, store)
  const sent = names && sentOf(names)
  return {
    ...(names && sent ? { namespaces: sent, namespaces_truncated: names.length > sent.length } : {}),
    namespace_label: labelStore === 'tempo' ? traceNamespaceKey(obs.traces.namespaceAttribute) : obs.logs.names.namespace,
    ...(others ? { other_stores: others } : {}),
  }
}
