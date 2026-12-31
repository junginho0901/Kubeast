// A field's data links (Grafana's fieldConfig links) and the console chips of a row's labels, worked out from the row
// alone, with nothing read: a link's address is written from the row's value and labels, then it is told apart as an
// address of this console (Explore or a stored dashboard, the shapes an AI answer's console_links has) or one outside
// (http and https only). The screen draws a console address only while the dashboards module is on and the person holds
// the grant on its cluster, as it does for an AI answer's links (exploreLinksShown).

import type { Link } from '../model'
import type { RowEnv } from './common'
import { EXPLORE_MODULE, EXPLORE_PERMISSION } from '@/utils/exploreLinks'
import { safeHttpHref } from '@/utils/safeHttpHref'
import { measuredLabels } from '@/utils/scrapeLabels'

/** What a link's text may name of the row it is on. */
export interface LinkRow {
  // the cell's text, its raw text and its number ('' when it is not one)
  valueText: string
  valueRaw: string
  valueNumeric: string
  fieldName: string
  labels: Record<string, string>
  seriesName: string
  // the time of the point or cell in milliseconds since 1970 (none where the value has no time)
  valueTime?: string
  // the spacing of the series the point is of, in milliseconds, where the panel knows it (the bucket a menu's Explore entries look at)
  stepMs?: number
  // the width of the block or cell that starts at the value's time, in milliseconds (a state block, a status history cell): the span a menu's Explore entries look at
  spanMs?: number
  // the name the field is shown under (the field's name where none is given)
  displayName?: string
  // the other cells of a table row, in column order
  fields?: Array<{ name: string; text: string }>
}

/** What a data link of a series may name: its name, labels and the value text and number the panel shows for it, and the time of the point when it has one. */
export function seriesLinkRow(name: string, labels: Record<string, string>, text: string, value: number | null, timeMs?: number | null, stepMs?: number, spanMs?: number): LinkRow {
  const real = value !== null && Number.isFinite(value)
  const at = timeMs !== undefined && timeMs !== null && Number.isFinite(timeMs)
    ? { valueTime: String(Math.round(timeMs)), ...(stepMs !== undefined && stepMs > 0 ? { stepMs } : {}), ...(spanMs !== undefined && spanMs > 0 ? { spanMs } : {}) }
    : {}
  return { valueText: text, valueRaw: real ? String(value) : '', valueNumeric: real ? String(value) : '', fieldName: name, labels, seriesName: name, ...at }
}

// ${__data.fields.Name} is ${__data.fields["Name"]} for a name of letters, digits and _ (published dashboards write it so)
const TOKEN = /\$\{__(value|field|series)(?:\.([A-Za-z_][\w.]*))?(?:\["([^"\\]{1,200})"\])?\}|\$\{__data\.fields(?:\[(\d{1,4})\]|\["([^"\\]{1,200})"\]|\.([\p{L}\p{N}_]{1,200}))\}/gu

/** The names a link's address may hold besides the dashboard's variables, for the editor's suggestions. */
export const LINK_NAMES: readonly string[] = [
  '__value.text', '__value.raw', '__value.numeric', '__value.time', '__field.name', '__field.displayName', '__field.labels.', '__series.name',
  '__url_time_range', '__all_variables', '__from', '__to',
]
/** The names a table row alone can fill. */
export const TABLE_LINK_NAMES: readonly string[] = ['__data.fields[0]', '__data.fields["name"]']

/** A series' labels as Grafana writes ${__field.labels} (`a="1", b="2"`, by name) and ${__field.labels.__values} (`1, 2`). */
export function labelsText(labels: Record<string, string>, valuesOnly = false): string {
  return Object.keys(labels).sort().map((k) => (valuesOnly ? labels[k] : `${k}=${JSON.stringify(labels[k])}`)).join(', ')
}

/**
 * The first name of what was pressed (__value, __field, __series, __data) an address still holds once everything is written
 * in: such an address is no link. Other names left in it (__url_tab_state, __user.login) are followed as written.
 */
export const unfilledName = (address: string): string | undefined => /\$\{__(?:field|value|values|series|data)(?![A-Za-z0-9_])[^}]*\}?/.exec(address)?.[0]

/** The link's text with the row's values written in, each encoded as a URL part, so a value never adds to the address anything but its own text. Names it does not know stay for the dashboard's variables. */
export function expandLink(text: string, row: LinkRow): string {
  return text.replace(TOKEN, (whole, root: string | undefined, rest: string | undefined, label: string | undefined, index: string | undefined, column: string | undefined, dotted: string | undefined) => {
    const put = (v: string | undefined) => (v === undefined ? whole : encodeURIComponent(v))
    if (root === undefined) {
      // only a table row has other cells: anywhere else the name is empty, never left in the address
      const fields = row.fields
      if (!fields) return ''
      const cell = index !== undefined ? fields[Number(index)] : fields.find((f) => f.name === (column ?? dotted))
      return put(cell?.text ?? '')
    }
    // the bracket form names a label whose name has a dot, and nothing else
    if (label !== undefined) return root === 'field' && rest === 'labels' ? put(row.labels[label]) : whole
    if (root === 'value') {
      if (rest === 'time') return put(row.valueTime ?? '')
      if (rest === undefined || rest === 'text') return put(row.valueText)
      if (rest === 'raw') return put(row.valueRaw)
      if (rest === 'numeric') return put(row.valueNumeric)
      return whole
    }
    if (root === 'series') return rest === 'name' ? put(row.seriesName) : whole
    if (rest === 'name') return put(row.fieldName)
    if (rest === 'displayName') return put(row.displayName ?? row.fieldName)
    if (rest === 'labels' || rest === 'labels.__values') return put(labelsText(row.labels, rest !== 'labels'))
    if (rest?.startsWith('labels.')) return put(row.labels[rest.slice('labels.'.length)])
    return whole
  })
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const ADDRESS_MAX = 4000
// a stored dashboard's address carries the range and the variables (${__all_variables}), so its query is as long as any address may be
const DASHBOARD_PATH = new RegExp(`^/dashboards/(?:${UUID}|grafana/[A-Za-z0-9_-]{1,128})(\\?[A-Za-z0-9_.~=&%-]{0,${ADDRESS_MAX - 60}})?$`)

/** The console path that takes a link to a Grafana dashboard (`/d/<uid>`) to the stored dashboard imported with that uid: its page asks the list for the uid and goes on, or says there is none. */
export const grafanaDashboardPath = (uid: string, query: string): string => `/dashboards/grafana/${uid}${query ? `?${query}` : ''}`

export type LinkTarget =
  | { kind: 'console'; path: string; cluster: string }
  | { kind: 'external'; href: string }

/** What an address leads to: a path of this console (Explore with its cluster named, or a stored dashboard, on the dashboard's own cluster) or an http(s) address; anything else is no link. */
export function linkTarget(address: string, dashboardCluster: string): LinkTarget | null {
  const text = address.trim()
  if (!text || text.length > ADDRESS_MAX || unfilledName(text) !== undefined) return null
  if (text.startsWith('/')) {
    if (text.startsWith('//') || text.includes('\\')) return null
    const grafana = grafanaPath(text)
    if (grafana) {
      const path = storedDashboardPath('', grafana.query, grafana.uid)
      return path && dashboardCluster ? { kind: 'console', path, cluster: dashboardCluster } : null
    }
    if (DASHBOARD_PATH.test(text)) return dashboardCluster ? { kind: 'console', path: text, cluster: dashboardCluster } : null
    if (!text.startsWith('/explore?')) return null
    let url: URL
    try {
      url = new URL(text, 'https://console.invalid')
    } catch {
      return null
    }
    const cluster = url.searchParams.get('cluster')
    if (url.origin !== 'https://console.invalid' || url.pathname !== '/explore' || !cluster) return null
    return { kind: 'console', path: text, cluster }
  }
  const href = safeHttpHref(text)
  return href ? { kind: 'external', href } : null
}

export interface RowLink {
  title: string
  target: LinkTarget
  newTab: boolean
  // the panel's one-click link: a click on a point or a row follows it with no menu
  oneClick?: boolean
}

export interface LinkAccess {
  modules: { known: boolean; names: readonly string[] }
  has: (perm: string, cluster: string) => boolean
  // the namespaces a grant on the cluster is limited to (null = none)
  grant: (cluster: string) => string[] | null
}

/** The links of one row: each written from the row (and the dashboard's variables by `write`), kept when it is an address and, for this console's, when the person may open it. */
export function rowLinks(links: Link[] | undefined, row: LinkRow, write: (text: string) => string, dashboardCluster: string, access: LinkAccess, writeAddress: (text: string) => string = write): RowLink[] {
  const out: RowLink[] = []
  for (const l of links ?? []) {
    const target = linkTarget(writeAddress(expandLink(l.url, row)), dashboardCluster)
    if (!target) continue
    if (target.kind === 'console' && !consoleAllowed(target.cluster, access)) continue
    const title = write(expandLink(l.title || l.url, row))
    out.push({ title: title.length > 200 ? title.slice(0, 200) : title, target, newTab: l.newTab === true || target.kind === 'external', ...(l.oneClick === true ? { oneClick: true } : {}) })
  }
  return out
}

/** The links of one row whose address keeps a name nothing filled: listed, never followed. */
export function unfilledLinks(links: Link[] | undefined, row: LinkRow, write: (text: string) => string, writeAddress: (text: string) => string = write): { title: string; name: string }[] {
  return (links ?? []).flatMap((l) => {
    const name = unfilledName(writeAddress(expandLink(l.url, row)))
    if (name === undefined) return []
    const title = write(expandLink(l.title || l.url, row))
    return [{ title: title.length > 200 ? title.slice(0, 200) : title, name }]
  })
}

/** A console address is shown while the dashboards module is on, the person may open its screens on that cluster and the grant is not limited to namespaces (an address names no namespace to check). */
export function consoleAllowed(cluster: string, access: LinkAccess): boolean {
  if (!access.modules.known || !access.modules.names.includes(EXPLORE_MODULE)) return false
  if (!access.has(EXPLORE_PERMISSION, cluster)) return false
  return !access.grant(cluster)?.length
}

// ---- a click on a row, a slice or a bar sets a dashboard variable

/** The panel's `ext` key that says which column or label of a row sets which variable. */
export const ROW_SELECT_KEY = 'kubeast.rowSelect'

/** What the panel names ({column, variable}) when both are words and the dashboard has the variable; null otherwise. */
export function selectConfigOf(panel: { ext?: Record<string, unknown> }, variables: string[] | undefined): { column: string; variable: string } | null {
  const want = (panel.ext ?? {})[ROW_SELECT_KEY] as { column?: unknown; variable?: unknown } | undefined
  if (!want || typeof want.column !== 'string' || !want.column || typeof want.variable !== 'string' || !variables?.includes(want.variable)) return null
  return { column: want.column, variable: want.variable }
}

// ---- 10-7: a label that names a Pod, Node, Service or Namespace is a chip that opens the console's drawer

export type ChipKind = 'Pod' | 'Node' | 'Service' | 'Namespace'

export interface LabelChip {
  kind: ChipKind
  name: string
  namespace?: string
  // the label the chip is made from
  label: string
}

const KIND_OF_LABEL: Record<string, ChipKind> = { pod: 'Pod', node: 'Node', service: 'Service', namespace: 'Namespace' }
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/
const DNS_NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/

/** The chips of a row's labels: the label `pod`, `node`, `service` or `namespace` holding a Kubernetes name (a Pod and a Service also need the row's `namespace`). A panel of a cluster other than the selected one gets none, as the drawer reads the selected cluster. */
export function labelChips(all: Record<string, string>, sameCluster: boolean): LabelChip[] {
  if (!sameCluster) return []
  const labels = measuredLabels(all)
  const namespace = labels.namespace ?? ''
  const nsOk = namespace.length > 0 && namespace.length <= 63 && DNS_LABEL.test(namespace)
  const out: LabelChip[] = []
  for (const [label, kind] of Object.entries(KIND_OF_LABEL)) {
    const name = labels[label]
    if (typeof name !== 'string' || !name) continue
    if (kind === 'Namespace') {
      if (nsOk) out.push({ kind, name, label })
    } else if (kind === 'Node') {
      if (name.length <= 253 && DNS_NAME.test(name)) out.push({ kind, name, label })
    } else if (nsOk && name.length <= 253 && DNS_NAME.test(name)) {
      out.push({ kind, name, namespace, label })
    }
  }
  return out
}

/** The permission a chip's drawer reads with: a Pod's own, the objects' for the rest. */
export const chipPermission = (kind: ChipKind): string => (kind === 'Pod' ? 'resource.pod.read' : 'resource.objects.read')

/** The chips the person may open on the cluster: the grant for the kind, and for a grant limited to namespaces only an object of one of them (a Node has none). */
export function chipsShown(chips: LabelChip[], cluster: string, has: (perm: string, cluster: string) => boolean, grant: (cluster: string) => string[] | null): LabelChip[] {
  const limited = grant(cluster)
  return chips.filter((c) => {
    if (!has(chipPermission(c.kind), cluster)) return false
    if (!limited?.length) return true
    const ns = c.kind === 'Namespace' ? c.name : c.namespace
    return c.kind !== 'Node' && !!ns && limited.includes(ns)
  })
}

/** Whether a panel has anything to draw of data links and chips: the view gave it its environment, it knows its cluster, and the field has links or a series' labels name an object. Pure, so the grants are read only where this is true. */
export function mayHaveExtras(links: Link[] | undefined, labels: Array<Record<string, string> | undefined>, rowEnv: RowEnv | undefined, cluster: string): boolean {
  return !!rowEnv && !!cluster && ((links?.length ?? 0) > 0 || labels.some((l) => labelChips(l ?? {}, true).length > 0))
}

/** The uid and query of a link to a Grafana dashboard (`/d/<uid>`, `/d/<uid>/<slug>?…`, a `/` path only); null for any other address. */
export function grafanaPath(address: string): { uid: string; query: string } | null {
  const m = /^\/d\/([A-Za-z0-9_-]{1,128})(?:\/[^?#]*)?(?:\?([^#]*))?(?:#.*)?$/.exec(address.trim())
  return m ? { uid: m[1], query: m[2] ?? '' } : null
}

/** The console address of a stored dashboard with the query of the Grafana address it replaces, written again so only characters an address may carry stay; null when it is still not one. */
export function storedDashboardPath(id: string, query: string, grafanaUid = ''): string | null {
  const text = new URLSearchParams(query).toString().replace(/\+/g, '%20').replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  const path = grafanaUid ? grafanaDashboardPath(grafanaUid, text) : `/dashboards/${id}${text ? `?${text}` : ''}`
  return DASHBOARD_PATH.test(path) ? path : null
}

/** Of the dashboards a Grafana uid names (it is no unique key: one JSON imported on two clusters keeps it twice), the one a link goes to at once, or the ones the person chooses among: the one of the cluster the link is read on first; with several of it, or none of it and several others, those several. */
export function pickByUid<T extends { id: string; scope: { cluster: string } }>(items: T[], cluster: string): { go: T } | { choose: T[] } | null {
  if (items.length === 0) return null
  const here = items.filter((i) => i.scope.cluster === cluster)
  if (here.length === 1) return { go: here[0] }
  if (here.length === 0 && items.length === 1) return { go: items[0] }
  return { choose: here.length > 1 ? here : items }
}

/** What a dashboard link carries of the view it is on: the range (keepTime) and the variables' values (includeVars, the `var-` keys of the address). */
export interface LinkView {
  range: { from: string; to: string }
  params: URLSearchParams
}

/** An address with the view's range and variables added where the link asked and the address names none of its own (Grafana's keepTime and includeVars). */
export function withView(address: string, link: { keepTime?: boolean; includeVars?: boolean }, view: LinkView): string {
  // an address with a name nothing filled stays as written: rewriting its query would hide the name
  if ((!link.keepTime && !link.includeVars) || unfilledName(address) !== undefined) return address
  const hash = address.indexOf('#')
  const head = hash >= 0 ? address.slice(0, hash) : address
  const tail = hash >= 0 ? address.slice(hash) : ''
  const q = head.indexOf('?')
  const base = q >= 0 ? head.slice(0, q) : head
  const own = new URLSearchParams(q >= 0 ? head.slice(q + 1) : '')
  // a key the address names itself is kept as it is; a variable's several values are all added
  const named = new Set(own.keys())
  const add = (key: string, value: string) => { if (!named.has(key)) own.append(key, value) }
  if (link.keepTime) {
    add('from', view.range.from)
    add('to', view.range.to)
  }
  if (link.includeVars) view.params.forEach((value, key) => { if (key.startsWith('var-')) add(key, value) })
  const text = own.toString().replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${base}${text ? `?${text}` : ''}${tail}`
}
