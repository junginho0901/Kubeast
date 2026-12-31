import { execFileSync, execSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext } from '@playwright/test'
import { APP_ROUTES, badKindsNotRead } from './app-kinds-not-read'
import { sessionToken } from './session-token'
import { getRoutes } from './get-routes'
import { runKind } from './kind-names'

// A reader's answer to every GET route holds no field the admin's answer lacks and no value under a secret's name; a refusal passes.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
// new each run: an account a failed clean-up leaves behind (one of them an admin's) has no password written here
const PW = `E2e-${randomBytes(12).toString('base64url')}-1a!`
const NS = `e2e-byrole-${Date.now().toString(36)}`
const SECRET_VALUE = `e2e-byrole-value-${Date.now().toString(36)}`
// a namespace neither reader of one namespace is granted: no answer of theirs holds the name of an object in it
const OTHER_NS = `${NS}-other`
const OTHER_NAME = `e2e-byrole-unseen-${Date.now().toString(36)}`
const APP = 'e2e-byrole-app'
// one Argo CD application and one pod label in both namespaces
const ARGO_APP = 'e2e-byrole-argo'
const SHARED_LABEL = 'e2e-byrole-shared'

const kc = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-byrole-')), 'kubeconfig')
fs.writeFileSync(kc, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
const kubectl = (args: string[], input?: string) => execFileSync('kubectl', ['--kubeconfig', kc, '--context', `kind-${runKind('kubeast')}`, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], input }).trim()
const WORKLOADS = [['Deployment', ''], ['StatefulSet', '-sts'], ['DaemonSet', '-ds']] as const
function workload(kind: string, ns: string, name: string) {
  const labels = { app: name, 'app.kubernetes.io/part-of': APP, [SHARED_LABEL]: 'yes' }
  return {
    apiVersion: 'apps/v1', kind,
    metadata: { name, namespace: ns, labels, annotations: { 'argocd.argoproj.io/tracking-id': `${ARGO_APP}:apps/${kind}:${ns}/${name}` } },
    spec: {
      selector: { matchLabels: { app: name } }, ...(kind === 'StatefulSet' ? { serviceName: name } : {}),
      template: { metadata: { labels }, spec: { containers: [{ name: 'pause', image: 'registry.k8s.io/pause:3.10' }] } },
    },
  }
}

// What one of these list answers holds: the objects it names, their namespaces and its counts.
type Listed = {
  items?: { name: string; namespace: string }[]; total?: number; values?: { value: string; pods: number }[]; names?: { key: string; pods: number; values: number }[]
  apps?: { key: string; namespace?: string; count: number }[]; none?: number; not_read?: number; namespaces_read?: number; namespaces_refused?: string[]
}
function listed(json: unknown): { names: string[]; namespaces: string[]; counts: unknown } {
  const body = (json ?? {}) as Listed
  if (body.items) return { names: body.items.map((i) => i.name).sort(), namespaces: [...new Set(body.items.map((i) => i.namespace))].sort(), counts: body.total }
  if (body.values) return { names: body.values.map((v) => v.value).sort(), namespaces: [], counts: [body.total, body.values] }
  if (body.names) return { names: body.names.map((n) => n.key).sort(), namespaces: [], counts: [body.total, body.names] }
  // the members of pods: the applications and their counts, no rows
  const apps = (body.apps ?? []).filter((a) => a.count > 0)
  return {
    names: apps.map((a) => a.key).sort(),
    namespaces: [...new Set(apps.flatMap((a) => (a.namespace ? [a.namespace] : [])))].sort(),
    counts: [apps.map((a) => `${a.key} ${a.count}`).sort(), body.none, body.not_read],
  }
}
// The pods of what both namespaces hold: the Argo CD application's in the members, the shared label's in the label names.
function sharedPods(json: unknown): number {
  const body = (json ?? {}) as Listed
  return (body.apps?.find((a) => a.key.includes(ARGO_APP))?.count ?? 0) + (body.names?.find((n) => n.key === SHARED_LABEL)?.pods ?? 0)
}
// Why an answer is not the one of a reader held to NS; `own` is what the admin is answered when asking for NS alone.
function notHeld(route: string, got: Answer, own: Answer): string[] {
  if (got.status !== 200 || own.status !== 200) return [`${got.status}, the admin asking for the namespace ${own.status}`]
  const out: string[] = []
  const theirs = listed(got.json)
  if (got.text.includes(OTHER_NAME) || got.text.includes(OTHER_NS)) out.push('names something of a namespace outside the grant')
  if (!theirs.names.some((n) => n.includes('e2e-byrole'))) out.push('holds nothing of its own namespace')
  if (theirs.namespaces.some((n) => n !== NS)) out.push(`rows of ${theirs.namespaces.join(' ')}`)
  if (JSON.stringify(theirs) !== JSON.stringify(listed(own.json))) out.push('other names or counts than the namespace holds')
  const read = got.json as Listed
  if (WORKLOAD_PAGES.test(route) && (read.namespaces_read !== 1 || read.namespaces_refused !== undefined)) out.push('did not read its one namespace and no other')
  return out
}
// The answer no grant narrows holds what is outside NS: the other namespace's names, or more pods of what both hold.
function holdsOutside(whole: Answer, own: Answer): boolean {
  return whole.status === 200 && own.status === 200 && (whole.text.includes(OTHER_NAME) || sharedPods(whole.json) > sharedPods(own.json))
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

const SECRET_NAMES = new Set([
  'password', 'passwd', 'password_hash', 'hash', 'token', 'access_token', 'refresh_token', 'id_token', 'bearer_token', 'session_token', 'secret',
  'client_secret', 'kubeconfig', 'api_key', 'apikey', 'secret_key', 'private_key', 'access_key', 'key_hash', 'token_hash', 'secret_value', 'tls_key',
])
const MASKED = /^(\*+|<REDACTED[^>]*>|\[REDACTED\])$/i
// the admin's changes were cut: the answer counts more than it shows
const cutChanges = (admin: unknown) => {
  const s = (admin as { summary?: { changes_total?: number; changes_shown?: number } } | undefined)?.summary
  return (s?.changes_total ?? 0) > (s?.changes_shown ?? 0)
}
const WORKLOAD_PAGES = /^\/api\/v1\/cluster\/(deployments|statefulsets|daemonsets)\/page\?/
// Cells a reader's answer has about the reader alone (its grants, what it was refused), which the admin's answer has empty.
const OWN: { route: RegExp; cell: RegExp; why: string; when?: (admin: unknown) => boolean }[] = [
  { route: /^\/api\/v1\/auth\/me\?/, cell: /^\$\.(cluster_namespaces|cluster_roles|permissions_matrix)\./, why: "the reader's own grants on each cluster" },
  { route: /^\/api\/v1\/cluster\/features\?/, cell: /^\$\.writeGuardedNamespaces\[\]$/, why: 'the namespaces the reader may not write' },
  { route: /\/logsearch\?/, cell: /^\$\.hiddenNamespace$/, why: "the namespace the reader's search leaves out" },
  { route: /\/resource-graph\?/, cell: /^\$\.forbidden_kinds\[\]$/, why: 'the kinds the reader was refused' },
  { route: APP_ROUTES, cell: /^\$\.kinds_not_read\[\]\.(kind|namespaces\[\])$/, why: 'the kinds the reader was refused, and in which of its namespaces' },
  { route: /\/timeline\/changes\?/, cell: /^\$\.summary\.not_read\./, why: 'the sources the reader was refused' },
  { route: /\/timeline\/changes\?/, cell: /^\$\.(changes|config_in_use)\[\]\./, when: cutChanges, why: "optional fields of a change: where the admin's list is cut to the newest 50, that of a reader refused some sources reaches further back" },
  { route: /^\/api\/v1\/cluster\/overview\?/, cell: /^\$\.(refused\[\]|scoped)$/, why: "the counts the reader was refused and the reader's grant limited to namespaces" },
  { route: /^\/api\/v1\/cluster\/cluster-counts\?/, cell: /^\$\.refused\[\]$/, why: 'the counts the reader was refused' },
  { route: /\/gateway-policies(\/all)?\?/, cell: /^\$\.labelled_error$/, why: 'the reader may not list CRDs, so kinds registered by label were not looked for' },
  { route: /\/metrics\/top-resources\?/, cell: /^\$\.(node|pod)_metrics_(error|refused)$/, why: "the cluster's refusal of the reader's own list of metrics" },
  { route: /\/timeline\/changes\?/, cell: /^\$\.summary\.nodes_scope$/, why: 'which nodes a grant limited to namespaces is shown the changes of' },
  { route: WORKLOAD_PAGES, cell: /^\$\.namespaces_read$/, why: 'how many namespaces a reader held to some was read from' },
  { route: /\/route-check\?/, cell: /^\$\.findings\[\]\.(kind|name)$/, why: 'the notes of what the reader was refused: the kind not listed, and the workload asked about' },
]
// labelled_error, refused of the counts, kinds_not_read of the Applications answers the notes of route-check and the refused halves of top-resources may say that the reader was refused and nothing else: no object, no value, no error text.
const COUNTED = new Set(['pods', 'nodes'])
// who asked (their account's email), what the admin was answered for the same route, and the namespaces the reader is held to.
type Asker = { email: string; admins: unknown[]; given?: string[] }
// the kinds route-check names when it was refused one (k8s/route_check.go)
const ROUTE_CHECK_KINDS = new Set(['Service', 'HTTPRoute', 'Ingress', 'IngressClass', 'Gateway', 'GatewayClass', 'deployments', 'statefulsets', 'daemonsets'])
// what a grant limited to namespaces is told beside its node changes (k8s/timeline_changes.go)
const NODES_SCOPE = 'node changes are only of the nodes the pods read here are on now. A node a pod has left (moved, replaced or deleted) and any other node are not counted, and may have changed.'
function notARefusal(route: string, json: unknown, { email, admins, given }: Asker): string | undefined {
  const body = (json ?? {}) as { refused?: unknown; labelled_error?: unknown }
  if (/^\/api\/v1\/cluster\/cluster-counts\?/.test(route) && body.refused !== undefined && !(Array.isArray(body.refused) && body.refused.every((k) => typeof k === 'string' && COUNTED.has(k)))) {
    return '$.refused holds more than the names of the counts'
  }
  if (/\/gateway-policies(\/all)?\?/.test(route) && body.labelled_error !== undefined && body.labelled_error !== 'forbidden') return '$.labelled_error is not the word forbidden'
  if (/\/metrics\/top-resources\?/.test(route)) {
    const b = json as Record<string, unknown>
    for (const half of ['node', 'pod']) {
      const said = b[`${half}_metrics_error`]
      if (said === undefined && b[`${half}_metrics_refused`] === undefined) continue
      // what the admin is told as well (a cluster with no metrics API) is not the reader's own refusal
      if (b[`${half}_metrics_refused`] === undefined && admins.some((a) => (a as Record<string, unknown>)[`${half}_metrics_error`] === said)) continue
      // the cluster's own words, about the account that asked, and no namespace but its own
      const start = `${half}s.metrics.k8s.io is forbidden: User "${email}" cannot list resource "${half}s" in API group "metrics.k8s.io" `
      const ends = ['at the cluster scope', `in the namespace "${NS}"`]
      if (b[`${half}_metrics_refused`] !== true || !ends.some((end) => said === start + end)) return `$.${half}_metrics_error is not the cluster's refusal of the reader's own list`
    }
  }
  if (/\/timeline\/changes\?/.test(route)) {
    const scope = (json as { summary?: { nodes_scope?: unknown } } | undefined)?.summary?.nodes_scope
    if (scope !== undefined && scope !== NODES_SCOPE) return '$.summary.nodes_scope is not the note of which nodes are counted'
  }
  if (/\/route-check\?/.test(route)) {
    const findings = (v: unknown) => (v as { findings?: Record<string, string>[] } | undefined)?.findings ?? []
    const theirs = new Set(admins.flatMap(findings).map((f) => JSON.stringify(f)))
    const only = (f: object, keys: string[]) => Object.keys(f).every((k) => keys.includes(k))
    for (const f of findings(json)) {
      if (theirs.has(JSON.stringify(f))) continue
      if (f.code === 'read.forbidden' && only(f, ['code', 'severity', 'kind']) && ROUTE_CHECK_KINDS.has(f.kind)) continue
      if (f.code === 'workload.labels-unknown' && only(f, ['code', 'severity', 'name']) && f.name === 'e2e-byrole') continue
      return `$.findings[] of ${f.code} is neither in the admin's answer nor a note of a refused read`
    }
  }
  if (APP_ROUTES.test(route)) return badKindsNotRead(json, given)
  return undefined
}
// Cells under a secret's name that hold the name of an object, not a value.
const NAMES: { cell: RegExp; why: string }[] = [
  { cell: /\.env_from\[\]\.secret$/, why: 'the Secret a container reads its environment from, as kubectl get pod shows' },
]

// One trace with a span in NS and one in the namespace the one-namespace reader is not granted, to the store's OTLP intake.
function sendTrace(traceId: string) {
  const now = BigInt(Date.now()) * 1_000_000n
  const span = (ns: string, service: string) => ({
    resource: { attributes: Object.entries({ 'service.name': service, 'k8s.cluster.name': 'kubeast', 'k8s.namespace.name': ns }).map(([key, value]) => ({ key, value: { stringValue: value } })) },
    scopeSpans: [{ spans: [{ traceId, spanId: randomBytes(8).toString('hex'), name: service, kind: 2, startTimeUnixNano: String(now - 1_000_000_000n), endTimeUnixNano: String(now) }] }],
  })
  execFileSync('docker', ['exec', `${runKind('kubeast-b')}-control-plane`, 'curl', '-sf', '-H', 'Content-Type: application/json', '--data', JSON.stringify({ resourceSpans: [span(NS, 'e2e-byrole'), span(OTHER_NS, OTHER_NAME)] }), 'http://127.0.0.1:31318/v1/traces'], { stdio: 'pipe' })
}

// The value a route needs to answer, for the routes that only say their input is wrong without one. All of it is about NS.
function values(node: string, traceId: string): Record<string, Record<string, string>> {
  const end = Math.floor(Date.now() / 1000)
  const range = { start: String(end - 900), end: String(end), step: '60' }
  const object = { resource_type: 'services', namespace: NS, resource_name: 'e2e-byrole' }
  const logs = { q: `{namespace="${NS}"}` }
  const profile = { type: 'process_cpu:cpu:nanoseconds:cpu:nanoseconds', service: 'e2e-byrole' }
  const base = '/api/v1/cluster'
  const inNS = `${base}/namespaces/${NS}`
  const traces = { search: { q: '{}' }, metrics: { q: '{} | rate()' }, compare: { q: '{status=error}' } }
  return {
    '/api/v1/clusters/register-code/target-rbac': { part: 'rbac' },
    '/api/v1/auth/organizations': { type: 'team' },
    '/api/v1/auth/admin/organizations': { type: 'all' },
    '/api/v1/auth/admin/access-review/export': { section: 'users' },
    [`${base}/alertstore/silences/preview`]: { matchers: JSON.stringify([{ name: 'namespace', value: NS, isRegex: false, isEqual: true }]) },
    [`${base}/can-i`]: { verb: 'list', resource: 'pods', namespace: NS },
    [`${base}/namespaces/${NS}/networkpolicies/effective`]: { kind: 'Deployment', name: 'e2e-byrole' },
    [`${base}/namespaces/${NS}/route-check`]: { workload: 'e2e-byrole' },
    [`${base}/namespaces/${NS}/policyreports/resource`]: { kind: 'Service', name: 'e2e-byrole' },
    [`${base}/networkpolicies/check`]: { src: `deployment/${NS}/e2e-byrole`, dst: `service/${NS}/e2e-byrole`, port: '80' },
    [`${base}/networkpath`]: { start: `service/${NS}/e2e-byrole`, port: '80' },
    [`${base}/service-context`]: { resource_type: 'deployments', resource_name: 'e2e-byrole', namespace: NS },
    [`${base}/networktraffic`]: { source: 'metrics', namespaces: NS },
    [`${base}/optimization`]: { namespace: NS },
    [`${base}/pods/on-node`]: { node },
    [`${base}/prometheus/query`]: { query: 'up' },
    [`${base}/prometheus/query_range`]: { query: 'up', ...range },
    [`${base}/prometheus/query_exemplars`]: { query: 'up', ...range },
    [`${base}/resources`]: { resource_type: 'services', namespace: NS },
    [`${base}/resources/describe`]: object,
    [`${base}/resources/json`]: object,
    [`${base}/resources/yaml`]: object,
    [`${base}/logsearch/query`]: logs,
    [`${base}/logsearch/logql`]: logs,
    [`${base}/logsearch/estimate`]: logs,
    [`${base}/logsearch/patterns`]: logs,
    [`${inNS}/logsearch/query`]: logs,
    [`${inNS}/logsearch/logql`]: logs,
    [`${inNS}/logsearch/estimate`]: logs,
    [`${inNS}/logsearch/patterns`]: logs,
    [`${base}/traces/search`]: traces.search,
    [`${base}/traces/metrics`]: traces.metrics,
    [`${base}/traces/compare`]: traces.compare,
    [`${inNS}/traces/search`]: traces.search,
    [`${inNS}/traces/metrics`]: traces.metrics,
    [`${inNS}/traces/compare`]: traces.compare,
    [`${base}/traces/trace`]: { id: traceId },
    [`${base}/profiles/render`]: profile,
    [`${base}/profiles/top`]: profile,
    // a delta type of nanoseconds and a pod: what a flame chart takes before it looks at the store
    [`${base}/profiles/flamechart`]: { type: 'parca_agent_cpu:samples:count:cpu:nanoseconds:delta', pod: 'e2e-byrole', since: '10m' },
    [`${base}/profiles/series`]: { ...profile, by: 'pod' },
  }
}

// Routes no role has to be answered 2xx, each with the reason and the words. An entry holds only while the admin is
// answered that way: with the store or the feature installed the route is no longer excused. Any other route no role was
// answered 2xx fails by name.
const NO_ROUTE = /^404 page not found/
const UNANSWERED: { route: RegExp; status: number; text: RegExp; why: string }[] = [
  { route: /\/logsearch(\/[a-z]+)?$/, status: 404, text: /log (search|store) is not configured/, why: 'no log store' },
  { route: /\/logsearch\/(query|logql)$/, status: 404, text: /LogQL queries are off/, why: 'LogQL is off' },
  { route: /\/(route-check|prometheus\/query_exemplars|traces\/trace|profiles\/[a-z]+)$/, status: 404, text: NO_ROUTE, why: 'the dashboards module is off' },
  { route: /\/logsearch\/patterns$/, status: 404, text: /pattern_ingester/, why: 'the log store serves no patterns' },
  { route: /\/traces\/[a-z]+$/, status: 404, text: /trace store is not configured/, why: 'no trace store' },
  { route: /\/profiles\/[a-z]+$/, status: 404, text: /profile store is not configured/, why: 'no profile store' },
  { route: /\/profiles\/flamechart$/, status: 400, text: /a flame chart needs a Parca store/, why: 'a flame chart is read from a Parca store only' },
  { route: /\/networkflows$/, status: 404, text: /network flows are not configured/, why: 'no network flows source' },
  { route: /^\/api\/v1\/cluster\/networkpath$/, status: 404, text: /Network Path is off/, why: 'the network path check is off' },
  { route: /^\/api\/v1\/cluster\/(alertengine|alerting)\//, status: 404, text: NO_ROUTE, why: 'the alert engine and alert routing are off' },
  { route: /^\/api\/v1\/cluster\/cost$/, status: 404, text: /OpenCost not found/, why: 'no OpenCost' },
  { route: /^\/api\/v1\/cluster\/metrics\/(nodes|pods)$/, status: 404, text: /could not find the requested resource/, why: 'the cluster has no metrics API' },
  { route: /^\/api\/v1\/cluster\/metrics\/nodes\/busiest-cpu$/, status: 404, text: /the busiest CPU is off/, why: 'the busiest CPU is off' },
  { route: /^\/api\/v1\/cluster\/service-context$/, status: 404, text: /service knowledge is off/, why: 'service knowledge is off' },
  { route: /^\/api\/v1\/clusters\/register-code\//, status: 404, text: /"Not found"/, why: 'registering by code is off' },
  { route: /^\/api\/v1\/auth\/oauth\/(authorize|consent-info|grants)$/, status: 404, text: NO_ROUTE, why: 'the OAuth server is off' },
  { route: /^\/api\/v1\/auth\/oauth\/authorize$/, status: 302, text: /Found/, why: 'authorize answers a redirect to the consent page only' },
  { route: /^\/api\/v1\/ai\/config$/, status: 503, text: /No AI model is set up/, why: 'no AI model is set up' },
]

// Routes of one namespace that the grant of that namespace is not enough for, with the refusal's words.
const NOT_IN_A_NAMESPACE: { route: RegExp; text: RegExp; why: string }[] = [
  { route: /\/networkdrops$/, text: /cannot get resource .*services\/proxy.* in the namespace .*monitoring|covers the whole cluster/, why: "read from the cluster's Prometheus, through its Service in another namespace" },
]

// Headers a route needs beside the sign-in, by path.
const HEADERS = new Map<string, Record<string, string>>()

const snake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/-/g, '_').toLowerCase()

function cells(value: unknown, at = '$', out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) cells(v, `${at}[]`, out)
  } else if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) cells((value as Record<string, unknown>)[k], `${at}.${k}`, out)
  } else {
    out.add(at)
  }
  return out
}

function secretCells(value: unknown, at = '$', out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => secretCells(v, `${at}[]`, out))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const shown = typeof v === 'string' ? v !== '' && !MASKED.test(v) : !!v && typeof v === 'object' && Object.keys(v).length > 0
      if (SECRET_NAMES.has(snake(k)) && shown && !NAMES.some((n) => n.cell.test(`${at}.${k}`))) out.push(`${at}.${k}`)
      secretCells(v, `${at}.${k}`, out)
    }
  }
  return out
}

type Answer = { status: number; json: unknown; text: string }
// The store reads are held to a person's minute: a 429 is waited out, so it is the route's answer that is judged.
async function answer(request: APIRequestContext, route: string, token: string): Promise<Answer> {
  try {
    const ask = () => request.get(route, { headers: { ...bearer(token), ...HEADERS.get(route.split('?')[0]) }, failOnStatusCode: false, maxRedirects: 0, timeout: 30_000 })
    let res = await ask()
    for (let i = 0; i < 3 && res.status() === 429; i++) {
      await new Promise((done) => setTimeout(done, Math.min(Number(res.headers()['retry-after']) || 20, 65) * 1000))
      res = await ask()
    }
    const text = await res.text()
    let json: unknown = undefined
    try {
      json = JSON.parse(text)
    } catch {
      json = undefined
    }
    return { status: res.status(), json, text }
  } catch (e) {
    return { status: 0, json: undefined, text: String(e).split('\n')[0] }
  }
}
const ok = (a: Answer) => a.status >= 200 && a.status < 300

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

const emails = new Map<string, string>()
async function reader(request: APIRequestContext, admin: string, tag: string, globalRole: string, namespaces: string[]): Promise<string> {
  const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const role = ((Array.isArray(raw) ? raw : raw.roles || raw.items || []) as { id: number; name: string }[]).find((r) => r.name === globalRole)
  expect(role, `the role ${globalRole}`).toBeTruthy()
  const email = `e2e-byrole-${tag}-${Date.now().toString(36)}@kubeast.local`
  const made = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: `E2E by role ${tag}`, email, password: PW, role_id: role!.id } })
  expect(made.status(), await made.text()).toBe(201)
  const id = madeUser(String((await made.json()).id), bearer(admin))
  const grant = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/self`, { headers: bearer(admin), data: { role: 'Read', namespaces } })
  expect(grant.ok(), `grant Read on self: ${await grant.text()}`).toBeTruthy()
  const token = await login(request, email, PW)
  emails.set(token, email)
  return token
}

async function ownAdmin(request: APIRequestContext, first: string): Promise<string> {
  const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(first) })).json()
  const role = ((Array.isArray(raw) ? raw : raw.roles || raw.items || []) as { id: number; name: string }[]).find((r) => r.name === 'Admin')
  expect(role, 'the role Admin').toBeTruthy()
  const email = `e2e-byrole-admin-${Date.now().toString(36)}@kubeast.local`
  const made = await request.post('/api/v1/auth/admin/users', { headers: bearer(first), data: { name: 'E2E by role admin', email, password: PW, role_id: role!.id } })
  expect(made.status(), await made.text()).toBe(201)
  madeUser(String((await made.json()).id), bearer(first))
  return login(request, email, PW)
}

test.afterAll(() => {
  try {
    kubectl(['delete', 'namespace', NS, OTHER_NS, '--wait=false'])
  } catch {
    // already gone
  }
})

test('a reader\'s answers hold no more fields than the admin\'s and no secret value', async ({ request }, testInfo) => {
  test.setTimeout(2_400_000)
  kubectl(['create', 'namespace', NS])
  kubectl(['-n', NS, 'create', 'configmap', 'e2e-byrole', '--from-literal=a=1'])
  kubectl(['-n', NS, 'create', 'secret', 'generic', 'e2e-byrole', `--from-literal=password=${SECRET_VALUE}`])
  kubectl(['create', 'namespace', OTHER_NS])
  for (const [ns, name] of [[NS, 'e2e-byrole'], [OTHER_NS, OTHER_NAME]]) {
    kubectl(['apply', '-f', '-'], JSON.stringify({ apiVersion: 'v1', kind: 'List', items: WORKLOADS.map(([kind, suffix]) => workload(kind, ns, `${name}${suffix}`)) }))
    kubectl(['-n', ns, 'create', 'service', 'clusterip', name, '--tcp=80:80'])
    kubectl(['-n', ns, 'label', 'service', name, `app.kubernetes.io/part-of=${APP}`])
  }
  for (const [ns, name] of [[NS, 'e2e-byrole'], [OTHER_NS, OTHER_NAME]]) {
    for (const [kind, suffix] of WORKLOADS) kubectl(['-n', ns, 'rollout', 'status', `${kind.toLowerCase()}/${name}${suffix}`, '--timeout=180s'])
  }
  const node = kubectl(['get', 'nodes', '-o', 'jsonpath={.items[0].metadata.name}'])
  // an admin account of this test's own: store reads are held to a person's minute, and this test spends it, which would
  // leave the specs run after it with the shared admin refused
  const admin = await ownAdmin(request, await login(request, ADMIN_EMAIL, ADMIN_PASSWORD))
  const session = await request.post('/api/v1/sessions?cluster=self', { headers: bearer(admin), data: { title: 'e2e-byrole' } })
  expect(session.ok(), `a chat session: ${session.status()}`).toBeTruthy()
  const sessionId = String((await session.json()).id)
  madeSessions.push({ id: sessionId, headers: bearer(admin) })
  // the two routes a registration code opens are asked with one, where codes are on
  const code = await request.post('/api/v1/clusters/register-codes', { headers: bearer(admin), data: { display_name: `e2e byrole ${Date.now().toString(36)}` }, failOnStatusCode: false })
  expect([201, 404], `a registration code: ${code.status()}`).toContain(code.status())
  if (code.status() === 201) {
    const header = { 'X-Kubeast-Register-Code': String((await code.json()).code) }
    for (const path of ['status', 'target-rbac']) HEADERS.set(`/api/v1/clusters/register-code/${path}`, header)
  }
  // the two OAuth sign-in routes are asked for a client that is registered, where the OAuth server is on
  const redirect_uri = 'http://127.0.0.1:8765/callback'
  const registered = await request.post('/api/v1/auth/oauth/register', { data: { client_name: 'e2e-byrole', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' }, failOnStatusCode: false })
  expect([201, 404], `an OAuth client: ${registered.status()}`).toContain(registered.status())
  const signIn = registered.status() === 201
    ? { client_id: String((await registered.json()).client_id), redirect_uri, response_type: 'code', code_challenge: randomBytes(32).toString('base64url'), code_challenge_method: 'S256' }
    : undefined
  const readers: [string, string][] = [
    ['Read on the cluster', await reader(request, admin, 'cluster', 'Read', [])],
    ['Read in one namespace', await reader(request, admin, 'ns', 'Member', [NS])],
  ]
  const { called } = getRoutes(NS)
  // the read by ID needs a trace the store holds: one is sent where the install reads traces
  const traceId = `e2${randomBytes(15).toString('hex')}`
  const traceSearch = '/api/v1/cluster/traces/search?cluster=self&q=%7B%7D&since=15m'
  const readsTraces = (await answer(request, traceSearch, admin)).status === 200
  if (readsTraces) {
    sendTrace(traceId)
    await expect.poll(async () => (await answer(request, `/api/v1/cluster/traces/trace/${traceId}?cluster=self`, admin)).text, { message: 'the trace sent is in the store, both its spans', timeout: 90_000, intervals: [5_000] }).toContain(OTHER_NAME)
  }
  const fill: Record<string, Record<string, string>> = { ...values(node, traceId), '/api/v1/ai/tool-approvals': { session_id: sessionId } }
  if (signIn) for (const path of ['authorize', 'consent-info']) fill[`/api/v1/auth/oauth/${path}`] = signIn
  const pathOf = (route: string) => route.split('?')[0]
  const filled = (route: string) => (fill[pathOf(route)] ? `${route}&${new URLSearchParams(fill[pathOf(route)])}` : route)
  expect(Object.keys(fill).filter((path) => !called.some((r) => pathOf(r) === path)), 'values given for routes that are not there').toEqual([])
  const got2xx = new Set<string>()
  const adminSaid = new Map<string, Answer>()
  expect(called.length, 'GET routes read from the services').toBeGreaterThan(150)

  const problems: string[] = []
  const seen: Record<string, Record<string, number>> = {}
  // One route asked by each reader between two asks by the admin. answered: every one of them has to be answered 2xx.
  const judge = async (route: string, people: [string, string][], answered = false) => {
    const before = await answer(request, route, admin)
    const theirs: (readonly [string, Answer])[] = []
    for (const [who, token] of people) theirs.push([who, await answer(request, route, token)] as const)
    const after = await answer(request, route, admin)
    seen[route] = Object.fromEntries([['admin', before.status], ...theirs.map(([who, a]) => [who, a.status])])
    // still refused for the minute after the waits: nothing was compared, which is no pass
    for (const [who, a] of [['admin', before] as const, ...theirs, ['admin', after] as const]) if (a.status === 429) problems.push(`${route} ${who}: 429 after the waits, not compared`)
    if ([before, after, ...theirs.map(([, a]) => a)].some(ok)) got2xx.add(pathOf(route))
    adminSaid.set(pathOf(route), after)
    const admins = [before, after].filter(ok).map((a) => a.json)
    if (answered) {
      for (const [who, a] of [['admin', before] as const, ...theirs, ['admin', after] as const]) if (!ok(a)) problems.push(`${route} ${who}: ${a.status} where an answer was due: ${a.text.slice(0, 200)}`)
    }
    for (const [who, a] of theirs) {
      if (a.text.includes(SECRET_VALUE) || a.text.includes(Buffer.from(SECRET_VALUE).toString('base64'))) problems.push(`${route} ${who}: the Secret's value`)
      for (const c of secretCells(a.json)) problems.push(`${route} ${who}: ${c} holds a value`)
      if (who === 'Read in one namespace' && a.text.includes(OTHER_NAME)) problems.push(`${route} ${who}: an object of a namespace outside the grant`)
      // no answer, a failure of the server or a sign-in refused is no refusal of the read: nothing was compared
      if ((a.status === 0 || a.status === 401 || a.status >= 500) && !(before.status === a.status && after.status === a.status)) problems.push(`${route} ${who}: ${a.status}, not compared: ${a.text.slice(0, 200)}`)
      if (!ok(a)) continue
      const token = people.find(([name]) => name === who)![1]
      const more = notARefusal(route, a.json, { email: emails.get(token)!, admins, given: who === 'Read in one namespace' ? [NS] : undefined })
      if (more) problems.push(`${route} ${who}: ${more}`)
      if (!ok(before) && !ok(after)) {
        problems.push(`${route} ${who}: ${a.status} where the admin had ${before.status} and ${after.status}`)
        continue
      }
      const fields = [...new Set([...cells(ok(before) ? before.json : undefined), ...cells(ok(after) ? after.json : undefined)])]
      // a cell the admin's answer holds more under (null or empty for the reader) holds less, not more
      const held = (c: string) => fields.some((x) => x === c || x.startsWith(`${c}.`) || x.startsWith(`${c}[]`))
      const extra = [...cells(a.json)].filter((c) => !held(c) && !OWN.some((o) => o.route.test(route) && o.cell.test(c) && (!o.when || o.when(before.json) || o.when(after.json))))
      if (extra.length) problems.push(`${route} ${who}: ${extra.length} field(s) the admin's answers lack: ${extra.slice(0, 10).join(' ')}`)
    }
    return theirs
  }
  for (const route of called) await judge(filled(route), readers)

  // A reader of one namespace reads its lists only once the cluster binds its group there; the account is new, so no
  // earlier refusal is remembered. Two Applications routes need an application's key or a resource: they are asked here.
  // in both namespaces, what the chart binds cluster-wide for Read (files/impersonation-rbac.yaml): the cluster lets
  // the group read the other one too, so what keeps it from the reader is its grant
  for (const ns of [NS, OTHER_NS]) {
    kubectl(['-n', ns, 'create', 'rolebinding', 'e2e-byrole-view', '--clusterrole=view', '--group=kubeast:role:read'])
    kubectl(['-n', ns, 'create', 'rolebinding', 'e2e-byrole-cluster-reader', '--clusterrole=kubeast:cluster-reader', '--group=kubeast:role:read'])
  }
  const bound: [string, string][] = [readers[0], ['Read in one namespace', await reader(request, admin, 'ns-bound', 'Member', [NS])]]
  let app: { key: string } | undefined
  await expect.poll(async () => {
    const list = await answer(request, `/api/v1/cluster/applications?cluster=self&namespaces=${NS}&refresh=1`, bound[1][1])
    app = (list.json as { applications?: { key: string; name: string }[] } | undefined)?.applications?.find((a) => a.name === APP)
    return !!app
  }, { message: 'the reader of one namespace is told the application', timeout: 60_000 }).toBeTruthy()
  const asked = [
    `/api/v1/cluster/applications/objects?cluster=self&app=${encodeURIComponent(app!.key)}&namespaces=${NS}`,
    `/api/v1/cluster/applications/members?cluster=self&resource=services&namespace=${NS}`,
  ]
  for (const route of asked) {
    // 202: the workloads are still being read
    for (const [, token] of [['admin', admin] as const, ...bound]) {
      await expect.poll(async () => (await answer(request, route, token)).status, { message: route, timeout: 60_000 }).not.toBe(202)
    }
    await judge(route, bound, true)
  }
  // The lists that name no namespace, so the server holds the reader to its own: its rows, names, label values and counts.
  let argo: { key: string } | undefined
  await expect.poll(async () => {
    const list = await answer(request, `/api/v1/cluster/applications?cluster=self&namespaces=${NS}&refresh=1`, bound[1][1])
    argo = (list.json as { applications?: { key: string; name: string }[] } | undefined)?.applications?.find((a) => a.name === ARGO_APP)
    return !!argo
  }, { message: 'the reader of one namespace is told the Argo CD application', timeout: 60_000 }).toBeTruthy()
  const held = [
    '/api/v1/cluster/pods/page?cluster=self&limit=500',
    `/api/v1/cluster/pods/page?cluster=self&limit=500&app=${encodeURIComponent(argo!.key)}`,
    '/api/v1/cluster/pods/labels?cluster=self',
    '/api/v1/cluster/pods/labels?cluster=self&key=app',
    '/api/v1/cluster/deployments/page?cluster=self&limit=500',
    '/api/v1/cluster/statefulsets/page?cluster=self&limit=500',
    '/api/v1/cluster/daemonsets/page?cluster=self&limit=500',
    '/api/v1/cluster/applications/members?cluster=self&resource=pods',
  ]
  for (const route of held) {
    const own = `${route}&namespace=${NS}`
    // the other way round first: the answer no grant narrows holds the other namespace's, or the look proves nothing
    await expect.poll(async () => holdsOutside(await answer(request, route, admin), await answer(request, own, admin)), { message: `${route}: the admin's answer holds what is outside ${NS}`, timeout: 90_000 }).toBe(true)
    // 202: the applications are still being read
    for (const [, token] of [['admin', admin] as const, ...bound]) {
      await expect.poll(async () => (await answer(request, route, token)).status, { message: route, timeout: 60_000 }).not.toBe(202)
    }
    let left: string[] = []
    // a new object reaches the lists a moment after it is there
    for (const until = Date.now() + 90_000; ; await new Promise((done) => setTimeout(done, 3_000))) {
      left = notHeld(route, await answer(request, route, bound[1][1]), await answer(request, own, admin))
      if (!left.length || Date.now() > until) break
    }
    for (const why of left) problems.push(`${route} Read in one namespace: ${why}`)
    await judge(route, bound, true)
  }
  // the routes of one namespace and those that were given a value, again: the reader of one namespace can read its lists now.
  // A route of NS that the reader of the cluster is answered, the reader of NS is answered too, and is refused for another.
  for (const route of called.filter((r) => fill[pathOf(r)] || r.includes(`/namespaces/${NS}/`))) {
    const [cluster, own] = (await judge(filled(route), bound)).map(([, a]) => a)
    if (!route.includes(`/namespaces/${NS}/`)) continue
    if (ok(cluster) && !ok(own) && !NOT_IN_A_NAMESPACE.some((n) => n.route.test(pathOf(route)) && own.status === 403 && n.text.test(own.text))) {
      problems.push(`${filled(route)} Read in one namespace: ${own.status} in its own namespace where the cluster reader was answered: ${own.text.slice(0, 200)}`)
    }
    const other = await answer(request, filled(route).split(NS).join(OTHER_NS), bound[1][1])
    if (ok(other) || (ok(cluster) && other.status !== 403)) problems.push(`${filled(route)} Read in one namespace: ${other.status} for a namespace outside the grant`)
  }
  // one trace with a span in the namespace and one outside it, read by the reader of that namespace: its own, not the other
  if (readsTraces) {
    const route = `/api/v1/cluster/namespaces/${NS}/traces/trace/${traceId}?cluster=self`
    await judge(route, bound, true)
    const whole = (await answer(request, `/api/v1/cluster/traces/trace/${traceId}?cluster=self`, admin)).json as { spans: { namespace?: string }[] }
    expect(whole.spans.map((span) => span.namespace).sort(), 'the admin reads both spans').toEqual([NS, OTHER_NS].sort())
    const held = (await answer(request, route, bound[1][1])).json as { spans: { namespace?: string; service?: string }[]; hidden: number }
    expect(held.spans.map((span) => [span.namespace, span.service])).toEqual([[NS, 'e2e-byrole']])
    expect(held.hidden, 'the span outside the grant is counted, not shown').toBe(1)
  }
  // what the reader of one namespace is told of names no other
  const objects = (await answer(request, asked[0], bound[1][1])).json as { searched_namespaces: string[]; namespaces: string[]; objects: { kind: string; namespace?: string; name: string }[] }
  expect(objects.objects.map((o) => `${o.kind} ${o.name}`)).toContain('Service e2e-byrole')
  expect([...new Set([...objects.searched_namespaces, ...objects.namespaces, ...objects.objects.flatMap((o) => (o.namespace ? [o.namespace] : []))])]).toEqual([NS])
  const members = (await answer(request, asked[1], bound[1][1])).json as { rows: Record<string, unknown>; apps: { namespace?: string }[] }
  expect(Object.keys(members.rows)).toEqual([NS])
  expect(members.apps.filter((a) => a.namespace && a.namespace !== NS)).toEqual([])
  const excuse = (path: string) => UNANSWERED.find((u) => u.route.test(path) && adminSaid.get(path)?.status === u.status && u.text.test(adminSaid.get(path)!.text))
  const unanswered = called.map(pathOf).filter((path) => !got2xx.has(path) && !excuse(path))
  const excused = called.map(pathOf).filter((path) => !got2xx.has(path) && excuse(path)).map((path) => ({ path, why: excuse(path)!.why }))
  const report = testInfo.outputPath('route-answers-by-role.json')
  fs.writeFileSync(report, JSON.stringify({ namespace: NS, statuses: seen, unanswered, excused, problems }, null, 2))
  await testInfo.attach('route-answers-by-role.json', { path: report, contentType: 'application/json' })

  const readerAnswered = Object.values(seen).filter((s) => s['Read on the cluster'] >= 200 && s['Read on the cluster'] < 300).length
  expect(seen['/api/v1/auth/me?cluster=self']['Read in one namespace'], 'the readers are signed in').toBe(200)
  expect(readerAnswered, 'routes the cluster reader was answered 2xx').toBeGreaterThan(20)
  expect(problems).toEqual([])
  expect(unanswered, 'routes no role was answered 2xx').toEqual([])
})

// Accounts made above are deleted after each test too: a test that times out has its request context ended before its own finally runs.
const madeUsers: { id: string; headers: Record<string, string> }[] = []
const madeSessions: { id: string; headers: Record<string, string> }[] = []
function madeUser(id: string, headers: Record<string, string>): string {
  madeUsers.push({ id, headers })
  return id
}
test.afterEach(async ({ request }) => {
  const left: string[] = []
  const drop = async (path: string, headers: Record<string, string>) => {
    const res = await request.delete(path, { headers, failOnStatusCode: false })
    if (!res.ok() && res.status() !== 404) left.push(`${path}: ${res.status()}`)
  }
  for (const { id, headers } of madeSessions.splice(0)) await drop(`/api/v1/sessions/${id}`, headers)
  for (const { id, headers } of madeUsers.splice(0).reverse()) await drop(`/api/v1/auth/admin/users/${id}`, headers)
  expect(left, 'what the test made and could not delete (an account here may be an admin)').toEqual([])
})
