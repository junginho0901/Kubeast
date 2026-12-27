import type { ClusterFeatures, StoreFeature } from '@/services/api/types'
import type { ObsSources } from '@/utils/obsSources'
import type { ClusterStore, ClusterStoreCreate, ClusterStoreUpdate, StoreAuthRequest } from '@/services/api/clusterStores'
import { urlProblem } from '@/utils/urlField'
import { authWouldMove } from '@/utils/storeAddress'
import { LOG_STORE_SERVICE_RE } from './logStoreService'

// The kinds each signal's stores may have, as services/pkg/cluster StoreKinds names them. A signal the list answer
// brings that this table does not know takes the kinds its own rows show, so a new signal needs no change here.
const KNOWN_KINDS: Record<string, string[]> = {
  logs: ['loki', 'victorialogs'],
  traces: ['tempo', 'jaeger', 'victoriatraces'],
  metrics: ['prometheus'],
  profiles: ['pyroscope', 'parca'],
}
// The signals the server takes a new store for before the cluster has one (the others appear once a row exists).
const CREATABLE = ['logs', 'traces', 'profiles']
const ORDER = ['metrics', 'logs', 'traces', 'profiles']
const NAME_RE = /^[a-z0-9]([-a-z0-9]{0,30}[a-z0-9])?$/
const VT_TENANT_RE = /^[0-9]{1,10}(:[0-9]{1,10})?$/
const UINT32_MAX = 4294967295
const VALUE_RE = /^[A-Za-z0-9_.:/-]{1,128}$/

// The signals the screen lists: those the answer holds rows of, then the ones a store can be added to, in a fixed order.
export function signalsOf(items: ClusterStore[]): string[] {
  const seen = new Set<string>([...CREATABLE, ...items.map((s) => s.signal)])
  return [...seen].sort((a, b) => {
    const ia = ORDER.indexOf(a)
    const ib = ORDER.indexOf(b)
    return (ia < 0 ? ORDER.length : ia) - (ib < 0 ? ORDER.length : ib) || a.localeCompare(b)
  })
}

export function kindsOf(signal: string, items: ClusterStore[]): string[] {
  const known = KNOWN_KINDS[signal]
  if (known) return known
  return [...new Set(items.filter((s) => s.signal === signal && s.kind).map((s) => s.kind as string))]
}

export function storesOf(items: ClusterStore[], signal: string): ClusterStore[] {
  return items.filter((s) => s.signal === signal).sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.name.localeCompare(b.name))
}

export type StoreAuthType = 'keep' | 'none' | 'bearer' | 'basic'

export interface StoreFormValue {
  name: string
  displayName: string
  kind: string
  url: string
  service: string
  tenant: string
  clusterValue: string
  scrapeInterval: string
  authType: StoreAuthType
  token: string
  username: string
  password: string
  isDefault: boolean
}

export const emptyStoreForm = (kind = ''): StoreFormValue => ({ name: '', displayName: '', kind, url: '', service: '', tenant: '', clusterValue: '', scrapeInterval: '', authType: 'none', token: '', username: '', password: '', isDefault: false })

export function formOfStore(s: ClusterStore): StoreFormValue {
  return { name: s.name, displayName: s.display_name ?? '', kind: s.kind ?? '', url: s.url ?? '', service: s.service ?? '', tenant: s.tenant ?? '', clusterValue: s.cluster_value ?? '', scrapeInterval: s.scrape_interval ?? '', authType: s.auth ? 'keep' : 'none', token: '', username: '', password: '', isDefault: s.is_default }
}

export type StoreProblem = 'name' | 'nameTaken' | 'kind' | 'address' | 'both' | 'service' | 'url' | 'withAuth' | 'authIncomplete' | 'authMoved' | 'tenantKind' | 'tenantVt' | 'value' | 'valueRequired' | 'scrapeInterval' | 'addressUrl' | 'serviceValue' | 'full' | null

// services/pkg/cluster ValidScrapeInterval: whole seconds, minutes or hours up to an hour.
function scrapeIntervalOk(text: string): boolean {
  const m = /^([1-9][0-9]{0,3})(s|m|h)$/.exec(text)
  return !!m && Number(m[1]) * (m[2] === 's' ? 1 : m[2] === 'm' ? 60 : 3600) <= 3600
}

// What keeps the form from being saved, in the order the server checks it; null when it can be.
export function storeProblem(signal: string, f: StoreFormValue, o: { creating: boolean; taken: string[]; kinds: string[]; count: number; max: number; before?: ClusterStore }): StoreProblem {
  if (o.creating) {
    if (!NAME_RE.test(f.name) || f.name.includes('--')) return 'name'
    if (o.taken.includes(f.name)) return 'nameTaken'
    if (o.max > 0 && o.count >= o.max) return 'full'
  }
  if (!o.kinds.includes(f.kind)) return 'kind'
  const url = f.url.trim()
  const service = f.service.trim()
  // a profile store is read by its URL alone
  if (url === '' && service === '') return signal === 'profiles' ? 'addressUrl' : 'address'
  if (url !== '' && service !== '') return 'both'
  if (url !== '' && urlProblem(url, { noQuery: true })) return 'url'
  if (service !== '' && !LOG_STORE_SERVICE_RE.test(service)) return 'service'
  if (f.authType === 'bearer' ? f.token.trim() === '' : f.authType === 'basic' ? f.username === '' || f.password === '' : false) return 'authIncomplete'
  if (service !== '' && (f.authType === 'bearer' || f.authType === 'basic' || f.authType === 'keep')) return 'withAuth'
  if (f.authType === 'keep' && authWouldMove(o.before?.url ?? '', url, !!o.before?.auth)) return 'authMoved'
  const tenant = f.tenant.trim()
  if (tenant !== '' && (f.kind === 'jaeger' || f.kind === 'parca')) return 'tenantKind'
  if (tenant !== '' && (f.kind === 'victoriatraces' || f.kind === 'victorialogs')) {
    if (!VT_TENANT_RE.test(tenant) || tenant.split(':').some((p) => Number(p) > UINT32_MAX)) return 'tenantVt'
  }
  const value = f.clusterValue.trim()
  if (value !== '' && !VALUE_RE.test(value)) return 'value'
  if ((signal === 'traces' || signal === 'profiles') && value === '') return 'valueRequired'
  if (signal === 'metrics' && service !== '' && (tenant !== '' || value !== '')) return 'serviceValue'
  if (signal === 'metrics' && f.scrapeInterval.trim() !== '' && !scrapeIntervalOk(f.scrapeInterval.trim())) return 'scrapeInterval'
  return null
}

function authOf(f: StoreFormValue): StoreAuthRequest | undefined {
  if (f.authType === 'bearer') return { type: 'bearer', token: f.token.trim() }
  if (f.authType === 'basic') return { type: 'basic', username: f.username, password: f.password }
  return undefined
}

export function createBody(signal: string, f: StoreFormValue): ClusterStoreCreate {
  const body: ClusterStoreCreate = { signal, name: f.name, kind: f.kind }
  if (f.displayName.trim()) body.display_name = f.displayName.trim()
  if (f.url.trim()) body.url = f.url.trim()
  if (f.service.trim()) body.service = f.service.trim()
  if (f.tenant.trim()) body.tenant = f.tenant.trim()
  if (f.clusterValue.trim()) body.cluster_value = f.clusterValue.trim()
  if (signal === 'metrics' && f.scrapeInterval.trim()) body.scrape_interval = f.scrapeInterval.trim()
  const auth = authOf(f)
  if (auth) body.auth = auth
  if (f.isDefault) body.is_default = true
  return body
}

// What changed against the stored row: nothing named stays as it is, so an untouched form sends {} (and a stored
// header is kept unless the form says none, bearer or basic).
export function updateBody(before: ClusterStore, f: StoreFormValue): ClusterStoreUpdate {
  const out: ClusterStoreUpdate = {}
  if (f.displayName.trim() !== (before.display_name ?? '')) out.display_name = f.displayName.trim()
  if (f.kind !== (before.kind ?? '')) out.kind = f.kind
  const url = f.url.trim()
  const service = f.service.trim()
  if (url !== (before.url ?? '')) out.url = url
  if (service !== (before.service ?? '')) out.service = service
  if (f.tenant.trim() !== (before.tenant ?? '')) out.tenant = f.tenant.trim()
  if (f.clusterValue.trim() !== (before.cluster_value ?? '')) out.cluster_value = f.clusterValue.trim()
  if (f.scrapeInterval.trim() !== (before.scrape_interval ?? '')) out.scrape_interval = f.scrapeInterval.trim()
  if (f.isDefault !== before.is_default) out.is_default = f.isDefault
  if (f.authType === 'none' && before.auth) out.auth = { type: 'none' }
  const auth = authOf(f)
  if (auth) {
    out.auth = auth
    out.url_seen = before.url ?? ''
  }
  return out
}

// Who sees the buttons that add, change, delete or default a store: the routes ask admin.clusters.update (the list asks admin.clusters.list).
export function canEditStores(has: (perm: string) => boolean): boolean {
  return has('admin.clusters.update')
}

// Who sees the buttons of Admin > Clusters that write: each route asks its own permission (register admin.clusters.create,
// edit admin.clusters.update, delete admin.clusters.delete, the access list admin.users.update, which the cluster grants are).
export function clusterWrites(has: (perm: string) => boolean): { register: boolean; edit: boolean; remove: boolean; access: boolean } {
  return { register: has('admin.clusters.create'), edit: has('admin.clusters.update'), remove: has('admin.clusters.delete'), access: has('admin.users.update') }
}

// What a signal with no store of the cluster's own reads, from the answer the screens already hold (/cluster/features
// through useObsSources): the install-wide store (its kind, and its name where the answer lists it), none, or unknown
// while that answer is not in. Only logs, traces and profiles can be added before a cluster has a row.
// 'installOff' is the install-wide switch of the signal (chart features.logSearch.enabled / features.traceStore.enabled /
// features.profileStore.enabled):
// off there, no cluster reads a store, so one added here changes nothing until the switch is on; 'none' is the switch on
// with this cluster not among those that read.
export type InstallStore = { state: 'reads'; store: string } | { state: 'none' } | { state: 'installOff'; key: string } | { state: 'unknown' }

const SWITCH_KEY: Record<string, string> = { logs: 'features.logSearch.enabled', traces: 'features.traceStore.enabled', profiles: 'features.profileStore.enabled' }

export function installStoreOf(signal: string, obs: Pick<ObsSources, 'logs' | 'traces' | 'profiles'>, features?: Pick<ClusterFeatures, 'logSearch' | 'traceStore' | 'profileStore' | 'modules'> | null): InstallStore {
  const src: { state: string; stores: string[]; choices: StoreFeature[] } | null = signal === 'logs' ? obs.logs : signal === 'traces' ? obs.traces : signal === 'profiles' ? obs.profiles : null
  if (!src || src.state === 'unknown') return { state: 'unknown' }
  if (src.state === 'off') {
    // the profile store's key is absent altogether while its switch is off
    const off = signal === 'profiles' ? !!features && features.profileStore?.enabled !== true : (signal === 'logs' ? features?.logSearch : features?.traceStore)?.enabled === false
    // the server leaves the key out with the dashboards module off too, whatever the store's switch is set to
    const moduleOff = signal === 'profiles' && !!features?.modules && !features.modules.enabled?.includes('dashboards')
    return off ? { state: 'installOff', key: moduleOff ? `modules.dashboards.enabled, ${SWITCH_KEY[signal]}` : SWITCH_KEY[signal] } : { state: 'none' }
  }
  const named = src.choices.find((c) => c.install)
  const store = named ? `${named.kind}/${named.name}` : (src.stores[0] ?? '')
  return store ? { state: 'reads', store } : { state: 'unknown' }
}

type Tr = (k: string, d: string, opts?: Record<string, unknown>) => string

// the line under a signal that has no store of the cluster's own: what is read in its place, or that nothing is
export function noStoreText(tr: Tr, install: InstallStore): string {
  if (install.state === 'reads') return tr('cluster.stores.noneReads', 'No store of its own: this cluster reads the install-wide store ({{store}}). Add a store to make only this cluster read another.', { store: install.store })
  if (install.state === 'installOff') return tr('cluster.stores.noneInstallOff', 'No store connected: this signal is switched off for the whole install, so a store added here is not read until the install turns it on (helm value {{key}}).', { key: install.key })
  if (install.state === 'none') return tr('cluster.stores.noneOff', 'No store connected: this signal is off for this cluster. Add a store to turn it on for this cluster only.')
  return tr('cluster.stores.none', "No store of its own: the install's store is read.")
}
