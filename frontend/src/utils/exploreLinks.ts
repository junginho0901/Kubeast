// The "Open in Explore" links beside an AI call (ai-service console_links.explore_links, the call's `explore_links`):
// the server made each address from the call's own query, window, cluster and store; the model wrote none. The screen
// draws one only while the dashboards module is on in this install and the person may open its screens on that
// cluster, so an answer saved before the module was turned off, or opened by someone without the grant, shows none.

import type { ModulesOn } from '@/modules/useModulesOn'

export const EXPLORE_MODULE = 'dashboards'
/** What opens the module's screens (its menu's requiredPermission). */
export const EXPLORE_PERMISSION = 'resource.dashboard.read'

/** What Explore's log and trace reads ask besides (read_gate of k8s-service's query routes). */
export const EXPLORE_POD_PERMISSION = 'resource.pod.read'

export interface ExploreLink {
  store: string
  query: string
  path: string
  cluster: string
  // the one namespace a log or trace link reads ('' = none); the address names the same
  namespace: string
  // a stored panel link's dashboard and panel titles
  title?: string
  // the last stored panel link: the service said other panels may read the metric
  more?: boolean
}

/** The store of a stored-panel link (ai-service console_links.PANEL_STORE) and its address: /dashboards/<id>?viewPanel=<name>&cluster=<id>
 * (in an answer saved before, the address names no cluster: the link's own is put there). */
export const PANEL_STORE = 'dashboard'
const PANEL_PATH = /^\/dashboards\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\?viewPanel=[A-Za-z0-9_.-]{1,100}(?:&cluster=([^&#]{1,300}))?$/

const NAMESPACE =/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/

const QUERY_MAX = 4000

/** A query holding this has a placeholder where a masked value was: run or opened as it is, it asks for something else.
 * The server's rule letter for letter (ai-service masked_writes, held by maskPlaceholder.cases.json and its test). */
const MASKED_PLACEHOLDER = /(?:<|\\u003[cC])(REDACTED:[^<>"'\\\r\n]*|(?:EMAIL|PHONE|RRN|CARD)_[0-9]+)(?:>|\\u003[eE])/
export const holdsMaskPlaceholder = (query: string): boolean => MASKED_PLACEHOLDER.test(query)

/** The links of one tool call as the saved call or the stream's event holds them; an entry that is not Explore's address on this console is left out. */
export function exploreLinksOf(call: unknown): ExploreLink[] {
  const raw = (call as { explore_links?: unknown } | null | undefined)?.explore_links
  if (!Array.isArray(raw)) return []
  const out: ExploreLink[] = []
  for (const item of raw) {
    const { store, query, path, namespace: named, cluster: panelCluster, title: rawTitle } = (item ?? {}) as Record<string, unknown>
    if (named !== undefined && typeof named !== 'string') continue
    if (typeof store !== 'string' || typeof query !== 'string' || typeof path !== 'string' || query.length > QUERY_MAX) continue
    // a stored panel that reads the same metric: this console's dashboard page with that panel opened
    if (store === PANEL_STORE) {
      const opened = PANEL_PATH.exec(path)
      // the address opens the cluster the link names
      if (named || typeof panelCluster !== 'string' || !panelCluster || !opened) continue
      if (opened[1] !== undefined && new URLSearchParams(`c=${opened[1]}`).get('c') !== panelCluster) continue
      const title = typeof rawTitle === 'string' ? rawTitle.slice(0, 200) : ''
      out.push({ store, query, path: opened[1] === undefined ? `${path}&cluster=${encodeURIComponent(panelCluster)}` : path, cluster: panelCluster, namespace: '', title, ...((item as { more?: unknown }).more === true ? { more: true } : {}) })
      continue
    }
    // a relative path of this console, on the Explore page only
    if (!path.startsWith('/explore?') || path.startsWith('//') || path.includes('\\')) continue
    let url: URL
    try {
      url = new URL(path, 'https://console.invalid')
    } catch {
      continue
    }
    const cluster = url.searchParams.get('cluster')
    if (url.origin !== 'https://console.invalid' || url.pathname !== '/explore' || !cluster) continue
    // a namespace is a name, only a log or trace link has one, and the address says the same as the link does
    const inPath = url.searchParams.get('namespace') ?? ''
    const namespace = named ?? ''
    if (inPath !== namespace || (namespace && (store === 'prometheus' || !NAMESPACE.test(namespace)))) continue
    out.push({ store, query, path, cluster, namespace })
  }
  return out
}

/** The links the screen draws: the module is on (its list is known) and the person holds the grant on the link's cluster,
 * `resource.pod.read` too for a log or trace link, and for a grant limited to namespaces (`grant`, its namespaces on
 * the cluster) only a log or trace link of one of them, as the server makes and checks the links. */
export function exploreLinksShown(
  links: ExploreLink[], modules: ModulesOn, has: (perm: string, cluster: string) => boolean, grant: (cluster: string) => string[] | null,
): ExploreLink[] {
  if (!modules.known || !modules.names.includes(EXPLORE_MODULE)) return []
  return links.filter((l) => {
    if (!has(EXPLORE_PERMISSION, l.cluster)) return false
    // a stored panel is a metrics link's companion: no pod permission, and none for a grant limited to namespaces
    const metrics = l.store === 'prometheus' || l.store === PANEL_STORE
    if (!metrics && !has(EXPLORE_POD_PERMISSION, l.cluster)) return false
    const limited = grant(l.cluster)
    // a grant limited to namespaces reads a log or trace link of one of its namespaces, and no other
    return !limited?.length || (!metrics && l.namespace !== '' && limited.includes(l.namespace))
  })
}
