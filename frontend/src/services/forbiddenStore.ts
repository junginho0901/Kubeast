// Which cluster resources the current page could not list because the API
// answered 403. Fed by the FORBIDDEN_EVENT the API client dispatches; read by
// the ForbiddenBanner (one line above the page) and by every list table so its
// empty row can say "no permission" instead of "no … found". A refused read beside
// a list (`listStatus: false`, the GPU metrics) is named in the banner only. The banner resets it
// whenever the route changes and ClusterProvider when the cluster does, and a refusal of a request sent
// while another cluster was selected is dropped; a refusal in a namespace
// goes when the page reads the kind in the namespace it now shows (forgetRefusedElsewhere), and a refusal of an
// address goes when a read of that address answers (forgetRefusedAt).

import { useSyncExternalStore } from 'react'
import { FORBIDDEN_EVENT, LIST_STATUS_EVENT, READ_ANSWERED_EVENT, ofSelectedCluster, type ForbiddenDetail, type ListStatusDetail, type ReadAnsweredDetail } from './api/client'
import { forbiddenResourceFromUrl, listNamespaceFromUrl, listSegmentFromUrl as segmentFromUrl } from '@/utils/forbiddenResource'

type Refusal = { segment: string; label: string; namespace: string | null; list: boolean; address: string }

// The address a read went to: its path and the query that says what it reads, with no host. A read of the same address that answers is the
// answer to that refusal; a read of another (another namespace, a description, a YAML) is not.
// What the query says is part of the read — which namespace, kind, object or filter it asks for — unless it only
// says which part or version of the same read to take. So the address keeps every query value but those of this
// list (the ones that page, order, narrow by text, bypass the cache, carry the revision held, say the time window of a range read or ask for
// names only): a value added later is part of the address until it is named here.
const SAME_READ_PARAMS = new Set(['cluster', 'force_refresh', 'refresh', 'names_only', 'start', 'end', 'step', 'revision', 'offset', 'limit', 'sort', 'dir', 'q', 'page', 'page_size', 'continue', '_'])

const queryOf = (url: string): URLSearchParams => new URLSearchParams(url.split('?')[1] ?? '')

const addressOf = (url: string, ofAllNamespaces = false): string => {
  let path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0].replace(/^\/api\/v1/, '').replace(/\/+$/, '').replace(/\/all$/, '')
  // the same list read for every namespace: no `/namespaces/<ns>` in the path, no `namespace=` or `namespaces=` in the query
  if (ofAllNamespaces) path = path.replace(/^\/cluster\/namespaces\/[^/]+\/(.+)$/, '/cluster/$1')
  const rest = Array.from(queryOf(url).entries()).filter(([k]) => !SAME_READ_PARAMS.has(k) && !(ofAllNamespaces && (k === 'namespace' || k === 'namespaces'))).map(([k, v]) => `${k}=${v}`).sort()
  return rest.length ? `${path}?${rest.join('&')}` : path
}

// The namespace a read is for: its path's, else the one its query names (a list of pods asked by `namespace=`, the
// Applications list by `namespaces=`).
const namespaceOf = (url: string): string | null => listNamespaceFromUrl(url) ?? (queryOf(url).get('namespace') || queryOf(url).get('namespaces') || null)

/** The read's path with its query params (what the API client's `params` holds) written into the address. */
export function withParams(url: string, params?: Record<string, unknown>): string {
  if (!params) return url
  const q = new URLSearchParams(url.split('?')[1] ?? '')
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    q.set(k, Array.isArray(v) ? v.join(',') : String(v))
  }
  const text = q.toString()
  return text ? `${url.split('?')[0]}?${text}` : url
}

const refusals = new Map<string, Refusal>()
let segments = new Set<string>()
let labels = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

const notify = () => {
  segments = new Set(Array.from(refusals.values()).filter((r) => r.list).map((r) => r.segment).filter(Boolean))
  labels = new Set(Array.from(refusals.values(), (r) => r.label))
  version += 1
  for (const l of listeners) l()
}

/** A 403 on a cluster read; `list` false for a read beside the list, which refuses no list of its segment. */
export function recordForbidden(url: string, list = true): void {
  const refusal = { segment: segmentFromUrl(url), label: forbiddenResourceFromUrl(url), namespace: namespaceOf(url), list, address: addressOf(url) }
  const key = `${refusal.address}\n${list}`
  if (refusals.has(key)) return
  refusals.set(key, refusal)
  notify()
}

/**
 * A read of the kind that answered, made in the namespace the page shows (`shown`, 'all' for every namespace):
 * the kind's refusals in other namespaces were for a choice the page has left, so they go. A read the page did
 * not choose — another namespace, or several read side by side as the Resource Graph does — leaves them.
 * A refusal of the same list read for every namespace (the address with only the namespace left out) goes too: the
 * page now shows the namespace it may read. One with another condition (a priority class) is another read and stays.
 */
export function forgetRefusedElsewhere(url: string, shown: string): void {
  const segment = segmentFromUrl(url)
  const namespace = namespaceOf(url)
  if (!segment || (namespace ?? 'all') !== shown) return
  let gone = false
  for (const [key, r] of refusals) {
    if (r.segment === segment && r.namespace !== null && r.namespace !== namespace) {
      refusals.delete(key)
      gone = true
    }
  }
  if (namespace !== null) {
    const all = addressOf(url, true)
    for (const [key, r] of refusals) {
      if (r.segment === segment && r.namespace === null && r.address === all) {
        refusals.delete(key)
        gone = true
      }
    }
  }
  if (gone) notify()
}

/** A read that answered: the refusals of its own address go. Those of another address of the kind stay. */
export function forgetRefusedAt(url: string): void {
  const address = addressOf(url)
  let gone = false
  for (const [key, r] of refusals) {
    if (r.address === address) {
      refusals.delete(key)
      gone = true
    }
  }
  if (gone) notify()
}

const shownNamespace = () => new URLSearchParams(window.location.search).get('namespace') || 'all'

if (typeof window !== 'undefined') {
  window.addEventListener(FORBIDDEN_EVENT, (e: Event) => {
    const d = (e as CustomEvent<Partial<ForbiddenDetail>>).detail
    // a refusal of a request sent while another cluster was selected is not this cluster's
    if (ofSelectedCluster(d)) recordForbidden(withParams(String(d?.url || ''), d?.params), d?.list !== false)
  })
  window.addEventListener(LIST_STATUS_EVENT, (e: Event) => {
    const d = (e as CustomEvent<ListStatusDetail>).detail
    if (d?.url && d.state !== 'error' && ofSelectedCluster(d)) {
      const url = withParams(d.url, d.params)
      forgetRefusedAt(url)
      forgetRefusedElsewhere(url, shownNamespace())
    }
  })
  window.addEventListener(READ_ANSWERED_EVENT, (e: Event) => {
    const d = (e as CustomEvent<ReadAnsweredDetail>).detail
    if (d?.url && ofSelectedCluster(d)) forgetRefusedAt(withParams(d.url, d.params))
  })
}

export function resetForbidden(): void {
  if (refusals.size === 0) return
  refusals.clear()
  notify()
}

/** Display names of every resource the page was refused, in a stable order (outside React: tests). */
export function forbiddenLabels(): string[] {
  return Array.from(labels).sort()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
const getVersion = () => version

/** Display names of every resource the page was refused, in a stable order. */
export function useForbiddenLabels(): string[] {
  useSyncExternalStore(subscribe, getVersion, getVersion)
  return forbiddenLabels()
}

/** The API segments of every list the page was refused. */
export function useForbiddenLists(): ReadonlySet<string> {
  useSyncExternalStore(subscribe, getVersion, getVersion)
  return segments
}

/** True when the list request for this API segment answered 403 (outside React: tests). */
export function isListForbidden(segment: string): boolean {
  return segments.has(segment)
}

/** True when the list request for this API segment ("pods", "vpas", "helm") answered 403. */
export function useForbidden(segment: string): boolean {
  useSyncExternalStore(subscribe, getVersion, getVersion)
  return isListForbidden(segment)
}
