import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Locator, type Page, type Request, type Route } from '@playwright/test'

import { ABSENT_SCREENS, AI_LAYER_EXEMPT, aiLayerScreens, clusterFor, DATA_MARK, DATA_SCREENS, dataRules, prepareScreen, switchedOff, readsNothing, standInAnswers, visitUrl } from './ai-layer-screens'
import { namesHeld, namesOf, wordsIn } from './shown-names'
import { leaveOutUnlessKit } from './kit-flag'
import { modulesOn } from './sidebar'
import { runKind } from './kind-names'

// Opt-in, not in the default run: E2E_AI_LAYERS=1 npx playwright test --project=ai-layers. One worker opens the screens
// one after another: about 30–35 min when every state passes (some 5 s a state), 45–90 min on a first run, where a
// state that fails asks again until its 15–20 s are up. E2E_AI_LAYERS_ONLY=<regular expression> runs the screens whose
// sidebar address it matches (and the exempt screens it matches), e.g. E2E_AI_LAYERS_ONLY='^/helm|^/cluster/search'.
//
// Every screen of the app's sidebar config (ai-layer-screens.ts) but those ai-layer-exempt.json names is opened in six
// states (and, where it has them, two more: `data` and `not-installed`), its reads answered in the browser: nothing on the cluster changes, and the floating chat's question is
// stopped and its body read, so no model is called (as floating-context.spec.ts does).
//   real        the cluster's own answer
//   refresh     after it, the page's Refresh answered 500 with a reason
//   refresh-refused-data  as refresh-refused on Cost and Policy Reports with the read that finds the source answering 200
//   refresh-502  after refresh-refused, on a few screens, the Refresh answered 502: the data does not come back
//   refresh-refused  the data shown again, then the page's Refresh answered 403 with a reason: the screen says no permission,
//               keeps no row of the data, and the layers say refused and no longer send the data
//   refused     every read of the screen 403 with a reason
//   failed      every read of the screen 500 with a reason
//   not-served  the reads k8s-service answers "not installed" for (handler/served.go ListIfServed: the CRD-backed lists
//               and the built-in APIs a cluster may not serve, NOT_SERVED_LISTS) an empty answer with
//               X-Kubeast-Not-Installed, what it sends when the cluster's API server answers such a kind's list with 404;
//               every other read as in empty. A screen that read none of them with the cluster's answer skips this state:
//               the server never says it of a built-in kind
//   empty       every read the cluster's answer with its lists emptied and its counts 0
//   data        Explore, Metrics, Logs and Traces only: the store reads answered with series, lines and traces carrying a mark
//               (DATA_MARK): a screen that shows the mark has data in its layers
//   not-installed  Cost and Policy Reports only: the read that finds OpenCost / the policy reports answers "not installed"
// In the last four the live updates are held (the socket and the event streams stay open with nothing on them), so no
// row of the cluster comes in over the stood-in answer. On the Dashboard the refused and failed states also open the
// Services card's window (ResourceModal), the Storage analysis (PVC and PV tabs) and the Optimization table, and hold their notices the same way. Advanced Search is held with a search typed
// (prepareScreen), since it says nothing before one.
//
// One rule for every screen: a notice the screen shows — the "No permission" banner or a list's refusal row, a failed
// read or Refresh with its reason, "… is not installed / not served", an empty list's row, and each screen's own notices
// in NOTICES — has a layer of the same meaning in what the floating chat is sent (refused naming the kinds, failed with
// the reason, not served naming the kind, zero items), and while the screen shows no rows no layer states a count the
// screen does not show. A screen with the cluster's answer and no notice sends its screen data (base). Each screen's
// states are attached as JSON. A refused or failed read the screen shows no notice for and no layer says is a failure of
// the check too, except on the screens ai-layer-exempt.json lists as reading nothing (readsNothing), with their reasons: a
// screen listed there that reads anything the stand-in answers is a failure too. A screen's Refresh answered 500 that draws no
// notice of a failure is a failure, and two notices of one meaning must each be said.

const EN = JSON.parse(fs.readFileSync(path.join(__dirname, '../../frontend/src/i18n/locales/en.json'), 'utf8'))
// A stand-in's reason starts with a mark of the read it answers (its path under /api/v1/, no query), so two reads' reasons
// differ and one read's, shown by a banner and a table both, is the same text. The mark is first so a shortened reason keeps it.
const REFUSED_BODY = 'e2e stand-in: this role may not list it (ai-layers)'
const BAD_GATEWAY_BODY = 'e2e stand-in: the gateway answered 502 (ai-layers)'
const FAILED_BODY = 'e2e stand-in: the list read failed on the server (ai-layers)'
const markOf = (pathname: string) => pathname.replace(/^\/api\/v1\//, '').replace(/[^A-Za-z0-9._\/-]/g, '_').slice(0, 60)
const reasonOf = (pathname: string, body: string) => `[${markOf(pathname)}] ${body}`
// the marks of the stand-in's reasons a text shows (the reason itself may be cut by the screen or by the layer, its mark is first)
const MARKS_SHOWN = /\[([A-Za-z0-9._\/-]*)\] e2e stand-in/g
const marksIn = (text: string) => [...text.matchAll(MARKS_SHOWN)].map((m) => m[1])
// a read and its one retry (the app's queries retry once, a second later) have answered
const QUIET_MS = 1_200

type Layer = { source: string; summary: string; data?: Record<string, unknown> }
type PageContext = { path: string; page_type: string; base?: Layer | null; overlays: Layer[] }
type State = 'real' | 'refresh' | 'refresh-refused' | 'refresh-refused-data' | 'refresh-502' | 'refused' | 'failed' | 'not-served' | 'empty' | 'data' | 'not-installed'
type StandIn = { hits: string[]; lastHit: number; lift: () => Promise<void> }
// what the screen shows, read in the page
type Shown = {
  ready: boolean // the title is up and nothing says Loading
  refused: string[] // the "No permission" banner and the lists' refusal rows
  failed: string[] // the failed reads' rows and the "Refresh failed" line, without Retry
  notServed: string[] // "… is not installed / not served" rows
  emptyRow: boolean // a list's empty row ("No items.", "No results found." or the page's own words), no notice in it
  rows: number // table rows of more than one cell
  text: string // main's visible text
  fleet: FleetRow[] // Fleet's rows: each says how its reads went in its own cells, with no notice testid
}
type FleetRow = { cluster: string; cells: Record<string, string | undefined> }
// a Fleet cell on screen (its testid after "fleet-") and the key of the cluster's entry in the layers
const FLEET_CELLS: Record<string, string> = { nodes: 'nodes', pods: 'pods', cpu: 'cpu', memory: 'memory', alerts: 'firing_alerts' }
// window: a window the state was held in again (the Dashboard's Services, Storage and Optimization windows)
type Row = { state: State; window?: string; problems: string[]; shown?: Omit<Shown, 'text' | 'ready'>; said?: Record<string, unknown>; note?: string; reads?: number }

// The floating chat's question, stopped in the browser: the page_context it carries is what the model would read.
async function captureFloating(page: Page) {
  const sent: PageContext[] = []
  let created = 0
  await page.route(/\/api\/v1\/sessions(\?|$)/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ json: { id: `e2e-ai-layers-${++created}`, title: 'New Chat', created_at: '', updated_at: '', message_count: 0 } })
      : route.fallback(),
  )
  await page.route(/\/api\/v1\/sessions\/e2e-ai-layers-\d+(\?|$)/, (route) =>
    route.fulfill({ json: { id: 'e2e-ai-layers', title: 'New Chat', created_at: '', updated_at: '', messages: [] } }),
  )
  await page.route(/\/api\/v1\/ai\/sessions\/e2e-ai-layers-\d+\/floating-chat/, (route) => {
    sent.push(route.request().postDataJSON().page_context)
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"content":"ok"}\n\ndata: [DONE]\n\n' })
  })
  return sent
}

async function openChat(page: Page) {
  if ((await page.getByTestId('floating-chat-panel').count()) === 0) await page.getByTestId('floating-chat-toggle').click()
  await expect(page.getByTestId('floating-chat-input')).toBeVisible()
}

async function closeChat(page: Page) {
  if ((await page.getByTestId('floating-chat-panel').count()) === 0) return
  await page.getByTestId('floating-chat-input').focus()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('floating-chat-panel')).toHaveCount(0)
}

async function ask(page: Page, sent: PageContext[]): Promise<PageContext> {
  await openChat(page)
  const input = page.getByTestId('floating-chat-input')
  const before = sent.length
  await input.fill('what is on this screen?')
  await input.press('Enter')
  await expect.poll(() => sent.length).toBe(before + 1)
  // Enter does not send while an answer is still coming; the Send button is back when it has ended
  await expect(page.getByTestId('floating-chat-panel').getByRole('button', { name: 'Send' })).toBeVisible()
  return sent[sent.length - 1]
}

// Reads no screen shows as its own, never stood in: the signed-in user and the admin settings, the cluster picker, the
// floating chat's conversation, the app's switches and the buttons' permission checks …
const APP_READS = /^\/api\/v1\/(auth\/|clusters(\/|$)|sessions(\/|$)|ai\/sessions\/|cluster\/(features|can-i|hygiene\/config)$)/
let appReads: Set<string> | undefined
// … and whatever else the app reads on a screen with no list of its own (the account page), learned once per worker.
async function readsOfTheApp(page: Page): Promise<Set<string>> {
  if (appReads) return appReads
  const seen = new Set<string>()
  const note = (r: Request) => {
    const u = new URL(r.url())
    if (r.method() === 'GET' && u.pathname.startsWith('/api/v1/')) seen.add(u.pathname)
  }
  page.on('request', note)
  await page.goto('/account?cluster=self')
  await expect(page.locator('main h1').first()).toBeVisible({ timeout: 30_000 })
  await openChat(page)
  // until no new address has been read for 3 s (at most 20 s), not for a fixed 2 s: an app read that goes out later is the app's too
  for (let quiet = Date.now(), n = seen.size, end = Date.now() + 20_000; Date.now() - quiet < 3_000 && Date.now() < end; await page.waitForTimeout(300)) {
    if (seen.size !== n) { n = seen.size; quiet = Date.now() }
  }
  page.off('request', note)
  appReads = seen
  return seen
}

// a key that says how many of something there are (not a page number or a page size)
const COUNT_KEY = /^(total|count|shown)$|_(count|total)$|^total_(?!pages$)/

// the counts of a summary object that no COUNT_KEY names (Pods' stats, the Cluster View's summary)
const SUMMARY_COUNT_KEY = /^(all|ready|pending|running|succeeded|failed|unknown|errors|warnings)$/

// the cluster's answer with nothing in it: every list empty and every count 0
function emptied(v: unknown): unknown {
  if (Array.isArray(v)) return []
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'number' && (COUNT_KEY.test(k) || SUMMARY_COUNT_KEY.test(k)) ? 0 : emptied(x)]))
}

// the screens' own empty sentences ("No GPU resources detected in this cluster."), which show a zero as the list's empty row does
const EMPTY_SENTENCES: string[] = []
;(function walk(o: unknown) {
  if (!o || typeof o !== 'object') return
  for (const [k, v] of Object.entries(o)) {
    if (k === 'empty' && typeof v === 'string' && v.length >= 8) EMPTY_SENTENCES.push(v)
    else walk(v)
  }
})(EN)
// a screen's empty sentence under another key (the Coverage map's "No workloads")
EMPTY_SENTENCES.push(JSON.parse(fs.readFileSync(path.join(__dirname, '../../frontend/src/modules/dashboards/locales/en.json'), 'utf8')).dashboards.coverage.noWorkloads)

// The list reads k8s-service answers "not installed" for (handler/served.go ListIfServed in routes/gateway.go,
// configuration.go, cluster.go and gpu.go): the read's list segment and the resource the header names. The Gateway API,
// VPA and Policy Reports lists are CRDs; the admission policies and DRA are the built-in APIs a cluster may not serve
// (utils/forbiddenResource BUILTIN_SEGMENTS). No other read is ever answered so.
const NOT_SERVED_LISTS: Record<string, string> = {
  gateways: 'gateways', gatewayclasses: 'gatewayclasses', httproutes: 'httproutes', grpcroutes: 'grpcroutes',
  referencegrants: 'referencegrants', backendtlspolicies: 'backendtlspolicies',
  vpas: 'verticalpodautoscalers',
  policyreports: 'policyreports',
  validatingadmissionpolicies: 'validatingadmissionpolicies', mutatingadmissionpolicies: 'mutatingadmissionpolicies',
  deviceclasses: 'deviceclasses', resourceclaims: 'resourceclaims', resourceclaimtemplates: 'resourceclaimtemplates',
  resourceslices: 'resourceslices',
}

// The resource X-Kubeast-Not-Installed names for a read of one of those lists (/<list>, /<list>/all,
// /namespaces/{ns}/<list>, Policy Reports' /policyreports/{summary,results,resource} and
// /namespaces/{ns}/policyreports/resource, where the cluster-wide /policyreports/resource is clusterpolicyreports), else
// null: a describe, a YAML or any other read.
function notServedAs(pathname: string): string | null {
  const parts = pathname.replace(/^\/api\/v1\//, '').replace(/^cluster\//, '').split('/').filter(Boolean)
  const [segment, rest] = parts[0] === 'namespaces' ? [parts[2], parts.slice(3)] : [parts[0], parts.slice(1)]
  const resource = segment ? NOT_SERVED_LISTS[segment] : undefined
  if (!resource) return null
  if (segment === 'policyreports') {
    if (parts[0] === 'namespaces') return rest.join('/') === 'resource' ? 'policyreports' : null
    if (rest.join('/') === 'resource') return 'clusterpolicyreports'
    return rest.length === 1 && ['summary', 'results'].includes(rest[0]) ? 'policyreports' : null
  }
  return rest.length === 0 || (parts[0] !== 'namespaces' && rest.join('/') === 'all') ? resource : null
}

// Answers every GET the screen makes under /api/v1/ but the app's own reads, until lifted.
async function standIn(page: Page, state: 'refused' | 'failed' | 'bad-gateway' | 'not-served' | 'empty', own: Set<string>): Promise<StandIn> {
  const s: StandIn = { hits: [], lastHit: 0, lift: async () => {} }
  const match = (u: URL) => u.pathname.startsWith('/api/v1/') && !APP_READS.test(u.pathname) && !own.has(u.pathname)
  const handler = async (route: Route) => {
    const req = route.request()
    if (req.method() !== 'GET') return route.fallback()
    // a live stream (pods, Helm releases) stays open with nothing on it
    if (req.resourceType() === 'eventsource') return new Promise<void>(() => {})
    const url = new URL(req.url())
    s.hits.push(url.pathname)
    s.lastHit = Date.now()
    // a page that moved on has dropped the request: its answer goes nowhere
    const answer = (a: Parameters<Route['fulfill']>[0]) => route.fulfill(a).catch(() => {})
    if (state === 'refused') return answer({ status: 403, json: { detail: reasonOf(url.pathname, REFUSED_BODY) } })
    if (state === 'bad-gateway') return answer({ status: 502, json: { detail: reasonOf(url.pathname, BAD_GATEWAY_BODY) } })
    if (state === 'failed') return answer({ status: 500, json: { detail: reasonOf(url.pathname, FAILED_BODY) } })
    // as ListIfServed answers: an empty list naming the resource
    const notServed = state === 'not-served' ? notServedAs(url.pathname) : null
    if (notServed) return answer({ status: 200, json: [], headers: { 'X-Kubeast-Not-Installed': notServed } })
    let body: unknown = []
    try {
      const real = await route.fetch()
      if ((real.headers()['content-type'] ?? '').includes('json')) body = emptied(await real.json())
    } catch {
      // the page moved on, or the cluster did not answer: an empty list stands in
    }
    s.lastHit = Date.now()
    return answer({ status: 200, json: body })
  }
  await page.route(match, handler)
  s.lift = () => page.unroute(match, handler)
  return s
}

// The notices read on screen, by testid and meaning: the shared ones (the banner, TableEmptyRow, RefreshFailure) and each
// screen's own. A screen's own notice tells what the layers must say as much as a shared one does, so a layer that
// stops saying refused or failed fails here too.
const NOTICES = {
  refused: [
    'forbidden-banner', 'table-forbidden',
    'helm-forbidden', 'helm-history-refused', 'helm-resources-refused', 'helm-section-refused', // Helm Releases, a release's tabs
    'cluster-view-forbidden', 'cluster-view-nodes-forbidden', // Cluster View: the summary, the node list
    'storage-pvcs-refused', 'storage-pvs-refused', 'optimization-table-refused', // the Dashboard's storage and optimization windows
    'resource-modal-refused', 'top-pods-refused', 'top-nodes-refused', // the Dashboard's windows and top cards
    'node-metrics-forbidden', 'pod-metrics-forbidden', // Monitoring's tabs
    'policy-kind-refused', // Gateway Policies' chips
    'alert-inbox-forbidden', // Alerts' inbox read
    'cost-status-refused', 'policy-reports-status-refused', // the read that finds OpenCost / the policy reports
    'policy-reports-summary-refused', // Policy Reports' totals
    'gitops-refused', 'gitops-forbidden', 'gitops-forbidden-in', // the GitOps lists: the whole list refused, a kind refused, a namespace not read
    'applications-refused', 'application-refused', 'applications-nothing-read', // the Applications list refused or with nothing read, one application refused
    'resource-graph-forbidden', 'timeline-forbidden', 'secrets-forbidden', 'dashboards-refused', 'service-map-namespaces-refused', 'app-map-refused', 'import-gnet-refused', 'gpu-dashboard-forbidden', // a screen's own refusal
    'dashboard-teams-refused', 'dashboard-temporary-refused', 'history-version-refused', 'dashboard-alert-lane-refused', // the dashboard editor's team list and temporary-dashboard limit, a dashboard's history
    '[data-testid="panel-error"][data-state="refused"]', // a query screen's panel (Explore, Metrics, Logs, Traces)
    'path-refused', 'resource-graph-refused', 'cluster-view-refused', 'cluster-view-nodes-refused',
  ],
  failed: [
    'table-load-error', 'refresh-failed',
    'helm-read-failed', 'helm-history-read-failed', 'helm-resources-read-failed', 'helm-section-failed',
    'cluster-view-read-error', 'cluster-view-nodes-failed',
    'storage-pvcs-failed', 'storage-pvs-failed', 'optimization-table-error',
    'resource-modal-read-failed', 'top-resources-read-failed', 'top-pods-metrics-error', 'top-nodes-metrics-error', 'prometheus-not-answering',
    'node-metrics-error', 'pod-metrics-error',
    'policy-reports-load-error', 'policy-kind-failed', 'search-failed', 'search-stale', 'hygiene-error',
    'alert-store-failed', // Alerts: Alertmanager's state could not be read
    'profiles-types-failed', // Profiles: the type list could not be read
    'cost-status-failed', 'policy-reports-status-failed', 'policy-reports-summary-failed', 'policy-reports-cluster-error',
    'cost-load-error',
    'profiles-failed', 'profiles-range-bad', 'profiles-b-bad', // Profiles: the read after Run failed, a range or B range that cannot be read
    'coverage-failed', 'coverage-list-failed', 'coverage-unread', 'coverage-sources-failed', // Coverage: the rules, the list, the dashboards it could not read
    'gitops-failed-read', 'gitops-failed', 'gitops-kinds-not-read', // the GitOps lists: the list not read, a kind not read, kinds left from an earlier answer
    'applications-failed-read', 'application-failed-read',
    'resource-graph-error', 'resource-graph-namespaces-failed', 'timeline-read-error', 'timeline-rollouts-error',
    'service-map-namespaces-failed', 'app-map-error', 'import-gnet-failed', 'gpu-dashboard-failed', 'search-unreadable', 'volumeattachments-read-failed', 'pod-status-read-failed',
    'gpu-realtime-not-answering', 'gpu-pods-metrics-not-answering', 'alert-rules-failed', 'alert-rules-error', 'alert-past-failed',
    'incident-refresh-failed', 'silence-refresh-failed', 'templates-failed', 'dashboard-unreadable', 'dashboard-preview-failed', 'dashboard-grafana-link-failed',
    'dashboard-teams-failed', 'dashboard-teams-refresh-failed', 'dashboard-temporary-refresh-failed', 'dashboard-alert-lane-failed', 'dashboard-alert-lane-refresh-failed', 'dashboard-temporary-failed', 'history-version-failed', 'dashboard-tag-links-failed', 'signal-sources-failed', 'why-empty-failed', // a dashboard's parts
    'cardinality-failed', 'drilldown-failed', 'logsearch-error', 'issues-error',
    'oauth-grants-failed', 'playlists-error', // Account's grants, the dashboards' playlists
    '[data-testid="panel-error"][data-state="failed"]', '[data-testid="panel-error"][data-state="refresh_failed"]',
    'path-error', 'gpu-dashboard-error', 'cluster-view-error', 'cluster-view-nodes-error', 'silence-list-failed', 'incident-read-error', 'hygiene-history-error',
  ],
  notServed: ['table-not-installed', 'cost-not-installed', 'policy-reports-not-installed', 'gitops-not-installed'],
}
// read with the line beside them, which holds the server's reason
const NOTICE_WITH_PARENT = ['node-metrics-error', 'pod-metrics-error', 'policy-reports-load-error', 'cost-load-error']

async function readShown(page: Page): Promise<Shown> {
  return page.evaluate(({ loading, notices, withParent, fleetCells }) => {
    const main = document.querySelector('main')
    const visible = (e: Element) => e.getClientRects().length > 0
    const text = (e: Element) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()
    const all = (selector: string) => [...document.querySelectorAll(selector)].filter(visible)
    // an entry that starts with [ is a selector as it stands
    const noticesOf = (ids: string[]) => all(ids.map((id) => (id.startsWith('[') ? id : `[data-testid="${id}"]`)).join(', '))
      .map((e) => text(withParent.includes(e.getAttribute('data-testid') ?? '') && e.parentElement ? e.parentElement : e))
    const rows = main ? [...main.querySelectorAll('tbody tr')].filter(visible) : []
    const oneCell = rows.filter((r) => r.children.length === 1 && (r.children[0] as HTMLTableCellElement).colSpan > 1)
    const mainText = main ? (main as HTMLElement).innerText : ''
    const h1 = main?.querySelector('h1')
    return {
      ready: !!h1 && visible(h1) && !mainText.includes(loading) && !main?.querySelector('[aria-busy="true"]'),
      refused: noticesOf(notices.refused),
      failed: noticesOf(notices.failed).map((t) => t.replace(/\s*Retry$/, '')),
      notServed: noticesOf(notices.notServed),
      emptyRow: oneCell.some((r) => !r.querySelector('[data-testid]') && text(r) !== '' && !text(r).includes(loading)),
      rows: rows.filter((r) => r.children.length > 1 && text(r) !== '').length,
      text: mainText,
      fleet: all('[data-testid^="fleet-row-"]').map((r) => ({
        cluster: r.getAttribute('data-testid')!.slice('fleet-row-'.length),
        cells: Object.fromEntries(fleetCells.map((c) => [c, r.querySelector(`[data-testid="fleet-${c}"]`)?.textContent?.trim()])),
      })),
    }
  }, { loading: EN.common.loading as string, notices: NOTICES, withParent: NOTICE_WITH_PARENT, fleetCells: Object.keys(FLEET_CELLS) })
}

// The words a layer uses for each meaning: a key holding something (refused: [kinds], refresh_failed: {at, reason},
// forbidden_kinds, rollouts_error, not_installed …) or a value that is the word itself (status: 'refused').
const MEANING = {
  refused: { key: /^(refused|forbidden|no_permission)$|^(refused|forbidden)_|_(refused|forbidden)$/, value: /^(refused|forbidden|no_permission)$/ },
  failed: { key: /^(failed|error|errors)$|^(failed|error)_|_(failed|error|errors)$/, value: /^(failed|error|list_failed|read_failed|refresh_failed)$/ },
  notServed: { key: /^not_(served|installed|found)($|_)|_not_(served|installed|found)$/, value: /^(not_served|not_installed|notInstalled)$/ },
}
type Meaning = keyof typeof MEANING

const present = (v: unknown) =>
  v === true || (typeof v === 'number' && v > 0) || (typeof v === 'string' && v.trim() !== '') ||
  (Array.isArray(v) && v.length > 0) || (!!v && typeof v === 'object' && Object.keys(v).length > 0)

// every key of a layer's data and of the objects under it, with where it is; a list of items is not gone into, since
// what an item holds is about that object, not about how the read went
function entries(data: unknown, at: string, out: [string, unknown, string][] = []): [string, unknown, string][] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out
  for (const [k, v] of Object.entries(data)) {
    out.push([k, v, `${at}.${k}`])
    entries(v, `${at}.${k}`, out)
  }
  return out
}

// the layers about the screen's reads: WatchProblemNotice says the live updates stopped, which is its own notice
const readLayers = (ctx: PageContext) => [ctx.base, ...ctx.overlays].filter((l): l is Layer => !!l && l.source !== 'WatchProblemNotice')

const saying = (ctx: PageContext, meaning: Meaning) => readLayers(ctx).filter((l) =>
  entries(l.data, l.source).some(([k, v]) => (MEANING[meaning].key.test(k) && typeof v !== 'number' && present(v)) || (typeof v === 'string' && MEANING[meaning].value.test(v))))

function countsSaid(ctx: PageContext): { where: string; value: number }[] {
  const out: { where: string; value: number }[] = []
  for (const l of readLayers(ctx)) {
    for (const [k, v, where] of entries(l.data, l.source)) if (typeof v === 'number' && COUNT_KEY.test(k)) out.push({ where, value: v })
    for (const m of l.summary.matchAll(/(\d+)\s*개|\b[A-Za-z]+: (\d+)\b(?: of (\d+)\b)?/g)) {
      out.push({ where: `${l.source} summary "${m[0]}"`, value: Number(m[1] ?? m[2]) })
      if (m[3]) out.push({ where: `${l.source} summary "${m[0]}"`, value: Number(m[3]) })
    }
  }
  return out
}

const saysZero = (ctx: PageContext) => countsSaid(ctx).some((c) => c.value === 0) || readLayers(ctx).some((l) =>
  entries(l.data, l.source).some(([k, v]) => /(^|_)(items|rows|results|events|list)$/.test(k) && Array.isArray(v) && v.length === 0))

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const fromTemplate = (s: string, name: string) => new RegExp(escapeRe(s).replace(escapeRe(`{{${name}}}`), '(.+?)'))
const REFUSAL = [fromTemplate(EN.layout.forbidden.body, 'resources'), fromTemplate(EN.common.forbiddenEmpty, 'resource')]
const NOT_SERVED = [fromTemplate(EN.common.notInstalledEmpty, 'resource'), fromTemplate(EN.common.notServedEmpty, 'resource')]
// the notices' own sentences, which a layer's summary may say instead of a key
const sentences = (texts: string[], patterns: RegExp[]) => texts.flatMap((t) => patterns.map((p) => p.exec(t)?.[0] ?? '')).filter(Boolean)
// the kinds the notices name ("Deployment, Namespace" in the banner)
const kindsNamed = (texts: string[], patterns: RegExp[]) => [...new Set(texts.flatMap((t) => patterns.flatMap((p) => p.exec(t)?.[1]?.split(', ') ?? [])))]
const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

const NUMBER = /(?<![\w.:-])\d+(?![\w.:%-])/g
function numbersOn(shown: Shown): Set<number> {
  // the list footer's "Showing 0 of 0" stands for a list it never got while a refusal or a failure shows
  const text = shown.refused.length || shown.failed.length ? shown.text.split(EN.common.paginationEmpty).join(' ') : shown.text
  return new Set([...text.replace(/(\d),(?=\d{3}\b)/g, '$1').matchAll(NUMBER)].map((m) => Number(m[0])))
}

// a value that holds a number above 0 anywhere in it
const positiveIn = (v: unknown): boolean => (typeof v === 'number' ? v > 0 : Array.isArray(v) ? v.some(positiveIn) : !!v && typeof v === 'object' ? Object.values(v).some(positiveIn) : false)

// the words the console writes itself (en.json), which are no names of the data a screen shows (shown-names.ts)
const CONSOLE_WORDS = new Set(wordsIn(JSON.stringify(EN)))

// the word every Fleet cell says in a state whose reads were all refused or all failed
const FLEET_WORD: Partial<Record<State, string>> = { refused: EN.fleet.forbidden, 'refresh-refused': EN.fleet.forbidden, failed: EN.fleet.failed, refresh: EN.fleet.failed }
const fleetSays = (rows: FleetRow[], word: string) => rows.length > 0 && rows.every((r) => Object.values(r.cells).every((c) => c === undefined || c === word))

// Fleet: each cell on screen is what the layers give for that cluster and key, and in a refused or failed state that
// state's word.
function judgeFleet(state: State, rows: FleetRow[], ctx: PageContext): string[] {
  const out: string[] = []
  const said = (ctx.base?.data?.clusters ?? []) as Record<string, unknown>[]
  for (const row of rows) {
    const entry = said.find((c) => c.cluster === row.cluster)
    for (const [cell, key] of Object.entries(FLEET_CELLS)) {
      const shows = row.cells[cell]
      if (entry?.[key] !== shows) out.push(`the screen shows ${cell} of ${row.cluster} as "${shows}"; the layers say "${String(entry?.[key])}"`)
      const word = FLEET_WORD[state]
      // no alerts cell while the alert inbox is off
      if (word && shows !== word && !(cell === 'alerts' && shows === undefined)) out.push(`${cell} of ${row.cluster} shows "${shows}", not "${word}"`)
    }
  }
  return out
}

// The Secrets table's own refusal row says "Secrets"; the kind the banner and the layers name is "Secret".
const kindAsNamed = (notice: string) => notice.replace(EN.secretsPage.forbidden, EN.common.forbiddenEmpty.replace('{{resource}}', 'Secret'))

// What the layers fail to say of what the screen shows, by the one rule.
function judge(state: State, shown: Shown, ctx: PageContext, mustServe = false, noRead = false, before: string[] | null = null): string[] {
  const out: string[] = []
  const summaries = readLayers(ctx).map((l) => l.summary.replace(/\s+/g, ' '))
  const sayItsSentence = (said: string[]) => said.some((s) => summaries.some((t) => t.includes(s)))
  const namesEach = (layers: Layer[], kinds: string[], what: string) => {
    const named = flat(JSON.stringify(layers))
    for (const k of kinds) if (!named.includes(flat(k))) out.push(`the screen names ${k} as ${what}; the layer saying ${what} does not`)
  }

  const fleet = shown.fleet.length > 0
  if (fleet) out.push(...judgeFleet(state, shown.fleet, ctx))
  if (shown.refused.length) {
    const kinds = kindsNamed(shown.refused.map(kindAsNamed), REFUSAL)
    const layers = saying(ctx, 'refused')
    if (layers.length) namesEach(layers, kinds, 'refused')
    else if (!sayItsSentence(sentences(shown.refused, REFUSAL))) out.push(`the screen says no permission (${kinds.join(', ') || shown.refused[0]}); no layer says refused`)
  }
  if (shown.failed.length) {
    if (!saying(ctx, 'failed').length && !sayItsSentence(shown.failed)) out.push(`the screen says "${shown.failed[0]}"; no layer says failed`)
  }
  // Each different reason the notices show (the same one twice, a banner and a table of one read, counts once) is in a layer,
  // in its data or its summary; a notice with no reason of ours is compared by its meaning alone
  const layersJson = JSON.stringify(readLayers(ctx))
  const marks = [...new Set([...shown.failed, ...shown.refused].flatMap(marksIn))]
  for (const mark of marks) if (!layersJson.includes(`[${mark}]`)) out.push(`the screen gives the reason of the read ${mark}; no layer does`)
  if (shown.notServed.length) {
    const kinds = kindsNamed(shown.notServed, NOT_SERVED)
    const layers = saying(ctx, 'notServed')
    if (layers.length) namesEach(layers, kinds, 'not served')
    else if (!sayItsSentence(sentences(shown.notServed, NOT_SERVED))) out.push(`the screen says "${shown.notServed[0]}"; no layer says not served`)
  }
  if (state === 'refresh-refused' || state === 'refresh-refused-data' || state === 'refresh-502') {
    // The data was shown, then a Refresh was refused (403) or, after that, answered 502: the data is down as on a first read
    // that was refused. The screen says so, holds no row, no card or list that names what it showed, and the layers hold none of
    // it either (by names, not by whether the summary changed: some screens' summary is a sentence that holds no data).
    // Fleet's rows are the cluster list, which is not stood in, and its cells say the refusal (judgeFleet)
    if (!fleet && (state === 'refresh-502' ? shown.failed.length + shown.refused.length === 0 : !shown.refused.length)) out.push(`the Refresh was answered ${state === 'refresh-502' ? '502 after a 403 and the screen shows no notice' : '403 and the screen does not say no permission'}`)
    if (!fleet && shown.rows > 0) out.push(`the screen keeps ${shown.rows} row(s) of the data it showed before`)
    const layersText = JSON.stringify(readLayers(ctx))
    for (const name of namesHeld(before ?? [], shown.text)) out.push(`the screen still shows "${name}" of the data it showed before`)
    for (const name of namesHeld(before ?? [], layersText)) out.push(`a layer still holds "${name}" of the data the screen showed before`)
    for (const [k, v, where] of readLayers(ctx).flatMap((l) => entries(l.data, l.source))) {
      if (/^(nodes|pod_health)$/.test(k) && positiveIn(v)) out.push(`a layer still says ${where} with a count above 0 (the overview's old value)`)
    }
  }
  const notice = shown.refused.length + shown.failed.length + shown.notServed.length > 0
  if (shown.emptyRow && !notice) {
    if (!saysZero(ctx)) out.push('the screen shows an empty list; no layer says zero items')
    for (const m of ['refused', 'failed', 'notServed'] as const) {
      if (saying(ctx, m).length) out.push(`the screen shows an empty list and no notice; ${saying(ctx, m).map((l) => l.source).join(', ')} says ${m}`)
    }
  }
  // with no rows on the screen every count a layer states must be one the screen shows ("No items." shows a zero)
  if (state !== 'real' && state !== 'refresh' && state !== 'data' && shown.rows === 0) {
    const numbers = numbersOn(shown)
    for (const c of countsSaid(ctx)) {
      if (!numbers.has(c.value) && !(c.value === 0 && (shown.emptyRow || (state === 'empty' && EMPTY_SENTENCES.some((t) => shown.text.includes(t)))))) out.push(`a layer says ${c.where} = ${c.value}; the screen shows no ${c.value}`)
    }
  }
  // A refused or failed read the screen shows no notice of: a layer must say refused or failed (either word: a 403 is a failed read
  // to a layer that does not tell who may not), unless the screen reads nothing it shows (readsNothing, with its reason)
  if ((state === 'refused' || state === 'failed') && !fleet && !notice && !noRead && !saying(ctx, 'refused').length && !saying(ctx, 'failed').length) {
    out.push(`every read of the screen answered ${state} and the screen shows no notice of it; no layer says refused or failed (an unknown notice is to be added to NOTICES, or the screen is to be listed in readsNothing with a reason)`)
  }
  if (state === 'data') {
    // the data answered the screen's reads has reached the screen, and the layers have it: a count, the mark, or the lines the layer holds
    const json = JSON.stringify(readLayers(ctx))
    const told = json.includes(DATA_MARK) || readLayers(ctx).some((l) => entries(l.data, l.source).some(([k, v]) => /^(series|log_lines|traces|spans|rows|items)$/.test(k) && typeof v === 'number' && v > 0))
    if (!shown.text.includes(DATA_MARK)) out.push('the data the stand-in answered is not on the screen: the check cannot tell what the layers should hold')
    else if (!told) out.push('the screen shows the answered data; no layer holds it (series, lines, traces or their names)')
    for (const m of ['refused', 'failed', 'notServed'] as const) {
      if (saying(ctx, m).length) out.push(`the screen shows data; ${saying(ctx, m).map((l) => l.source).join(', ')} says ${m}`)
    }
    for (const [k, v, where] of readLayers(ctx).flatMap((l) => entries(l.data, l.source))) {
      if (k === 'state' && typeof v === 'string' && /^(no_data|empty|no_source|not_run|loading|failed|refused)$/.test(v)) out.push(`the screen shows data; ${where} = ${v}`)
    }
  }
  if (state === 'not-installed') {
    if (!shown.notServed.length) out.push('the read that finds the source answered "not installed" and the screen shows no not-installed notice')
    if (!saying(ctx, 'notServed').length && !sayItsSentence(shown.notServed)) out.push('the read that finds the source answered "not installed"; no layer says not installed')
  }
  if (state === 'real' && !notice && !ctx.base?.summary) out.push('the screen shows its data and no notice; the layers have no screen data (base)')
  // the real answer must not be a failure, and a screen whose cluster has what it shows must not read as not served: the
  // layers may tell it truly and still the check has not seen the screen's data
  if (state === 'real' && shown.failed.length) out.push(`the cluster's real answer shows a failure: "${shown.failed[0]}"`)
  if (state === 'real' && mustServe && shown.notServed.length) out.push(`the screen says "${shown.notServed[0]}" on a cluster that has what it shows`)
  return out
}

const brief = ({ refused, failed, notServed, emptyRow, rows, fleet }: Shown) => ({ refused, failed, notServed, emptyRow, rows, fleet })
const briefSaid = (ctx: PageContext) => ({
  base: ctx.base ? ctx.base.summary : null,
  overlays: ctx.overlays.map((o) => o.source),
  refused: saying(ctx, 'refused').map((l) => l.source),
  failed: saying(ctx, 'failed').map((l) => l.source),
  notServed: saying(ctx, 'notServed').map((l) => l.source),
  counts: countsSaid(ctx),
})

// Reads the screen and asks the floating chat until the layers say what it shows, or the time is up: once the screen
// has stopped loading and, with a stand-in, its reads have answered.
async function holdState(page: Page, sent: PageContext[], screenPath: string, state: State, s: StandIn | null, mustServe = false, noRead = false, before: string[] | null = null): Promise<Row> {
  const started = Date.now()
  const limit = state === 'real' ? 20_000 : 15_000
  let row: Row | null = null
  for (;;) {
    const shown = await readShown(page)
    const quiet = !s || (s.hits.length > 0 && Date.now() - s.lastHit >= QUIET_MS) || (noRead && s.hits.length === 0 && Date.now() - started >= QUIET_MS * 2)
    if (quiet && (shown.ready || Date.now() - started > 8_000)) {
      const ctx = await ask(page, sent)
      const problems = ctx.path === screenPath ? judge(state, shown, ctx, mustServe, noRead, before) : [`the floating chat was sent the screen of ${ctx.path}`]
      // a screen listed as reading nothing that read something the stand-in answers (the app's own reads are not counted) is not one
      if (noRead && s && s.hits.length > 0) problems.push(`the screen is listed in readsNothing and read ${[...new Set(s.hits)].join(', ')}: take it out of ai-layer-exempt.json`)
      row = { state, problems, shown: brief(shown), said: briefSaid(ctx), ...(s ? { reads: s.hits.length } : {}) }
      if (problems.length === 0) return row
    }
    if (Date.now() - started > limit) {
      if (row) return row
      const why = s && s.hits.length === 0 ? "the screen read nothing the stand-in answers (each read it made counts as the app's own)" : 'the screen did not stop loading'
      return { state, problems: [why], shown: brief(shown) }
    }
    await page.waitForTimeout(400)
  }
}

// The page's Refresh pressed with every read it makes answered 500 (`failed`) or 403 (`refused`). The notice that comes must be
// the stand-in's: its text holds the mark of a read, or it was not on the screen before the press; a notice that stays where
// it was, with no reason, is not an answer to this Refresh. A Refresh that read nothing the stand-in answers is said so.
async function holdRefresh(page: Page, sent: PageContext[], screenPath: string, refresh: Locator, kind: 'failed' | 'refused' | 'bad-gateway', own: Set<string>, state: 'refresh' | 'refresh-refused' | 'refresh-refused-data' | 'refresh-502', names: string[] | null): Promise<Row> {
  await closeChat(page)
  const before = await readShown(page)
  const was = new Set([...before.failed, ...before.refused])
  const stand = await standIn(page, kind, own)
  const started = Date.now()
  await refresh.click()
  const answerOf = kind === 'failed' ? 500 : kind === 'refused' ? 403 : 502
  const until = Date.now() + 15_000
  let came = false
  while (!came && Date.now() < until) {
    const now = await readShown(page)
    came = [...now.failed, ...now.refused].some((t) => marksIn(t).length > 0 || !was.has(t)) || fleetSays(now.fleet, FLEET_WORD[state] ?? '')
    if (!came) await page.waitForTimeout(400)
  }
  let row: Row
  if (came) row = await holdState(page, sent, screenPath, state, stand, false, false, names)
  else if (stand.hits.length === 0) row = { state, problems: ['the page\'s Refresh made no read the stand-in answers (reads 0): the check cannot tell what it shows of a failed Refresh'], shown: brief(await readShown(page)), reads: 0 }
  else row = { state, problems: [`the page's Refresh was pressed and every read it made answered ${answerOf}; the screen shows no notice of it that is new or gives a reason (an unknown notice is to be added to NOTICES)`], shown: brief(await readShown(page)), reads: stand.hits.length }
  row.note = `${state} took ${Math.round((Date.now() - started) / 1000)} s`
  await stand.lift()
  return row
}

// B: the screens whose data is behind a read that finds its source (Cost: OpenCost, Policy Reports): that read answers as it does,
// 200, and only the data's read is refused.
const FINDING_READS: Record<string, string> = { '/cost': '/api/v1/cluster/cost/status', '/security/policyreports': '/api/v1/cluster/policyreports/status' }
// C: a 502 after the 403, held on four screens of different make, since each takes the time of a reload and a hold: a table
// list (a paged read), the Dashboard (cards, node list and top pods that are no table rows, and the overview in the layers), Cost
// (a status read and a data read) and GPU Dashboard (Prometheus-backed cards).
const REFUSED_THEN_502 = new Set(['/workloads/deployments', '/', '/cost', '/gpu/dashboard'])
// the time a screen's refreshes add to the slowest first-run screen (163 s, optin-1): the refused one 15 + 20 + 15 s, each pass after it likewise
const refreshBudgetMs = (screenPath: string) => 40_000 * ((REFUSED_THEN_502.has(screenPath) ? 1 : 0) + (FINDING_READS[screenPath] ? 1 : 0))

// The Dashboard's windows draw a refusal or a failure of their own: the Services card's list (ResourceModal), the Storage
// analysis (its PVC and PV tabs) and the Optimization table. Each is opened from the loaded Dashboard, its notice waited
// for, and held as the screen is.
type DashWindow = { name: string; open: (page: Page) => Promise<void>; notice: (state: 'refused' | 'failed') => string }
const dash = EN.dashboard
const DASHBOARD_WINDOWS: DashWindow[] = [
  { name: 'Services', open: (p) => p.getByTestId('stat-services').click(), notice: (s) => (s === 'refused' ? 'resource-modal-refused' : 'resource-modal-read-failed') },
  { name: 'Storage PVC', open: (p) => p.getByRole('button', { name: dash.quickActions.storage.title }).click(), notice: (s) => `storage-pvcs-${s}` },
  {
    name: 'Storage PV',
    open: async (p) => {
      await p.getByRole('button', { name: dash.quickActions.storage.title }).click()
      await p.getByRole('button', { name: dash.storage.tabs.pvs, exact: true }).click()
    },
    notice: (s) => `storage-pvs-${s}`,
  },
  { name: 'Optimization', open: (p) => p.getByRole('button', { name: dash.quickActions.optimization.title }).click(), notice: (s) => (s === 'refused' ? 'optimization-table-refused' : 'optimization-table-error') },
]
async function holdDashboardWindow(page: Page, sent: PageContext[], state: 'refused' | 'failed', s: StandIn, win: DashWindow, url: string, href: string): Promise<Row> {
  await closeChat(page)
  await page.goto(url)
  await prepareScreen(page, href)
  await win.open(page)
  const id = win.notice(state)
  if (!(await page.getByTestId(id).first().waitFor({ timeout: 20_000 }).then(() => true, () => false))) {
    return { state, window: win.name, problems: [`the ${win.name} window drew no ${id}`], shown: brief(await readShown(page)) }
  }
  return { ...(await holdState(page, sent, '/', state, s)), window: win.name }
}

// E2E_AI_LAYERS_ONLY: the sidebar addresses to run, as a regular expression
const ONLY = process.env.E2E_AI_LAYERS_ONLY ? new RegExp(process.env.E2E_AI_LAYERS_ONLY) : null
const picked = (href: string) => !ONLY || ONLY.test(href)

test.describe('the floating chat is sent what each screen shows', () => {
  for (const href of aiLayerScreens().filter(picked)) {
    const screenPath = href.split('?')[0]
    const cluster = clusterFor(href)
    test(`${href}: refused, failed, not served, empty and the real answer read the same in the layers`, async ({ page }) => {
      // the slowest screen took 163 s (optin-1) and the page's Refresh refused adds a reload, a ready wait of 20 s and a hold of 15 s at most
      test.setTimeout((screenPath === '/' ? 540_000 : 280_000) + refreshBudgetMs(screenPath))
      test.skip(await switchedOff(page, href, cluster), `${href} is hidden by its chart switch on this install: run it with the switch on`)
      const sent = await captureFloating(page)
      const own = await readsOfTheApp(page)
      const url = visitUrl(href, cluster)
      const rows: Row[] = []

      // the reads the screen makes with the cluster's answer: a screen that reads no list the server can answer
      // "not installed" for has no not-served state
      const readPaths = new Set<string>()
      const noteRead = (r: Request) => { if (r.method() === 'GET') readPaths.add(new URL(r.url()).pathname) }
      page.on('request', noteRead)
      await page.goto(url)
      await prepareScreen(page, href)
      rows.push(await holdState(page, sent, screenPath, 'real', null, clusterFor(href) === 'default'))
      page.off('request', noteRead)
      const notServedReads = [...readPaths].filter((p) => notServedAs(p) !== null)

      // the page's refresh: Refresh, or what a screen calls it ("Read again", "Read the panels again"), or a button whose testid ends in -refresh
      const refresh = page.locator('.page-head').first().getByRole('button', { name: /^(Refresh|Read again|Read the panels again|Reload|새로고침|다시 읽기)$/ })
        .or(page.locator('.page-head').first().locator('button[data-testid$="-refresh"]')).first()
      if (await refresh.isVisible()) {
        rows.push(await holdRefresh(page, sent, screenPath, refresh, 'failed', own, 'refresh', null))
        // the data shown again, then the Refresh refused: the screen says no permission and holds none of the data
        const real = rows[0]
        const reopen = async () => {
          await page.goto(url)
          await prepareScreen(page, href)
          const ready = Date.now() + 20_000
          while (!(await readShown(page)).ready && Date.now() < ready) await page.waitForTimeout(400)
          return namesOf((await readShown(page)).text, cluster, CONSOLE_WORDS)
        }
        if (real.shown && real.shown.failed.length + real.shown.refused.length === 0) {
          const names = await reopen()
          rows.push(await holdRefresh(page, sent, screenPath, refresh, 'refused', own, 'refresh-refused', names))
          // C: a 502 after that 403 does not bring the data back (the screen is in the refused state the page is left in)
          if (REFUSED_THEN_502.has(screenPath)) rows.push(await holdRefresh(page, sent, screenPath, refresh, 'bad-gateway', own, 'refresh-502', names))
          // B: the read that finds the source answers 200 and only the data's read is refused
          const found = FINDING_READS[screenPath]
          if (found) {
            const namesAgain = await reopen()
            rows.push(await holdRefresh(page, sent, screenPath, refresh, 'refused', new Set([...own, found]), 'refresh-refused-data', namesAgain))
          }
        }
      } else {
        rows.push({ state: 'refresh', problems: [], note: 'the screen has no refresh button in its head' })
      }

      await page.routeWebSocket(/\/wsMultiplexer/, () => {})
      for (const state of ['refused', 'failed', 'not-served', 'empty'] as const) {
        if (state === 'not-served' && notServedReads.length === 0) {
          rows.push({ state, problems: [], note: 'the screen reads no list k8s-service answers "not installed" for (NOT_SERVED_LISTS)' })
          continue
        }
        const answering = await standIn(page, state, own)
        await page.goto(url)
        await prepareScreen(page, href)
        rows.push(await holdState(page, sent, screenPath, state, answering, false, readsNothing(screenPath)))
        if (screenPath === '/' && (state === 'refused' || state === 'failed')) for (const win of DASHBOARD_WINDOWS) rows.push(await holdDashboardWindow(page, sent, state, answering, win, url, href))
        await answering.lift()
      }

      if (DATA_SCREENS.has(screenPath)) {
        // the store reads answered with data: what the screen shows of it is in the layers
        const answering = await standInAnswers(page, dataRules())
        await page.goto(url)
        await prepareScreen(page, href)
        rows.push(await holdState(page, sent, screenPath, 'data', answering))
        await answering.lift()
      }
      if (ABSENT_SCREENS[screenPath]) {
        const [route, body] = ABSENT_SCREENS[screenPath]
        const answering = await standInAnswers(page, [[route, () => body]])
        await page.goto(url)
        await prepareScreen(page, href)
        rows.push(await holdState(page, sent, screenPath, 'not-installed', answering))
        await answering.lift()
      }

      // Fleet keeps a row per cluster whatever its reads answered
      if (screenPath === '/fleet') {
        for (const r of rows) if (r.shown && r.shown.rows !== rows[0].shown?.rows) r.problems.push(`the screen shows ${r.shown.rows} row(s); with the cluster's answer ${rows[0].shown?.rows}`)
      }

      await test.info().attach('ai-layers.json', { body: JSON.stringify({ href, cluster, notServedReads, rows }, null, 2), contentType: 'application/json' })
      expect(rows.flatMap((r) => r.problems.map((p) => `${r.state}${r.window ? ` (${r.window} window)` : ''}: ${p}`)), `${href} on ${cluster}`).toEqual([])
    })
  }

  test('the screens ai-layer-exempt.json names send the floating chat nothing', async ({ page }) => {
    test.setTimeout(120_000)
    const exempt = AI_LAYER_EXEMPT.filter((e) => picked(e.path))
    test.skip(exempt.length === 0, `E2E_AI_LAYERS_ONLY matches no exempt screen`)
    const sent = await captureFloating(page)
    const sending: string[] = []
    for (const e of exempt) {
      await page.goto(visitUrl(e.path, clusterFor(e.path)))
      // what a screen registers comes with its data
      await page.waitForTimeout(2_000)
      // a run that names the dashboards module (E2E_DASHBOARDS=1 or E2E_MODULES_ON) has every screen: one that sends the visit elsewhere fails
      const away = new URL(page.url()).pathname !== e.path.split('#')[0] ? `${e.path} is not on this install (the visit ended on ${new URL(page.url()).pathname})` : ''
      if (leaveOutUnlessKit('E2E_DASHBOARDS', away, modulesOn().includes('dashboards'), 'E2E_MODULES_ON names dashboards')) continue
      // AI Chat draws no floating chat
      if ((await page.getByTestId('floating-chat-toggle').count()) === 0) continue
      const ctx = await ask(page, sent)
      if (ctx.path !== e.path.split('#')[0] || ctx.base || ctx.overlays.length) {
        sending.push(`${e.path}: ${JSON.stringify({ path: ctx.path, base: ctx.base?.source ?? null, overlays: ctx.overlays.map((o) => o.source) })}`)
      }
    }
    expect(sending, 'a screen named as sending nothing sends something').toEqual([])
  })

  // Monitoring's own notice "Metrics server not available for this cluster", which no state above draws on cluster
  // default (it runs metrics-server): the node and pod metrics reads are answered as k8s-service answers them for a
  // cluster that serves no metrics.k8s.io (a 404 in the API server's words, ErrMetricsNotServed). The tab's layer says
  // the notice, then what the tab draws in place of its rows (metricsTabView): on the Nodes tab "not available" with the
  // hint, on the Pods tab before a namespace is chosen the prompt.
  test('/monitoring: the page\'s notice that the cluster has no metrics-server reaches the floating chat', async ({ page }) => {
    test.skip(!picked('/monitoring'), 'E2E_AI_LAYERS_ONLY does not match /monitoring')
    test.setTimeout(120_000)
    const sent = await captureFloating(page)
    const notServed = { status: 404, json: { detail: 'the server could not find the requested resource' } }
    await page.route('**/api/v1/cluster/metrics/nodes*', (route) => route.fulfill(notServed))
    await page.route('**/api/v1/cluster/metrics/pods*', (route) => route.fulfill(notServed))
    const tabLayer = (ctx: PageContext, tab: string) => {
      const l = readLayers(ctx).find((x) => x.data?.tab === tab)
      return l ? { summary: l.summary, data: l.data } : null
    }
    const m = EN.monitoring
    await page.goto(visitUrl('/monitoring', clusterFor('/monitoring')))
    const notice = page.getByText(m.metricsUnavailable, { exact: true })
    await expect(notice).toBeVisible({ timeout: 20_000 })
    expect(tabLayer(await ask(page, sent), 'nodes')).toEqual({
      summary: `${m.nodes.title} — ${m.metricsUnavailable} — ${m.nodes.unavailable} — ${m.metricsServerHint}`,
      data: { tab: 'nodes', metrics_unavailable: true },
    })

    await closeChat(page)
    await page.getByRole('button', { name: m.tabs.pods, exact: true }).click()
    // the prompt's subtitle: its title is also the namespace picker's label
    await expect(page.getByText(m.namespace.promptSubtitle, { exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(notice).toBeVisible()
    expect(tabLayer(await ask(page, sent), 'pods')).toEqual({
      summary: `${m.pods.title} — ${m.metricsUnavailable} — ${m.namespace.promptTitle} — ${m.namespace.promptSubtitle}`,
      data: { tab: 'pods', filters: { namespace: '' }, metrics_unavailable: true },
    })
  })
})

// The windows the console wave added open on a screen, not in the sidebar: each says a refusal or a failure of its own
// read, and its layer in the floating chat says the same. Each is held with the read answered in the browser (a 403 with a
// reason, a 500 with a reason) and the chat's question stopped, as above. Written, not run in this wave.
const WINDOW_REASON = 'e2e stand-in: the read of this window failed (ai-layers)'
// the key follows the page's own platform rule (isMacPlatform), not the host: the Desktop Chrome device says Windows on a Mac laptop
const keyOf = async (page: Page) =>
  (await page.evaluate(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
    return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || '')
  }))
    ? 'Meta+k'
    : 'Control+k'
const layerOf = (ctx: PageContext, source: string) => readLayers(ctx).find((l) => l.source === source)

test.describe('the new windows tell the floating chat what they show', () => {
  for (const [state, status] of [['refused', 403], ['failed', 500]] as const) {
    test(`Go to window: the pods read ${state} is in the window and in its layer`, async ({ page }) => {
      test.setTimeout(120_000)
      const sent = await captureFloating(page)
      // only the window's own read (it carries the typed text); the list behind it reads without
      await page.route((url) => url.pathname === '/api/v1/cluster/pods/page' && (url.searchParams.get('q') ?? '') !== '', (route) => route.fulfill({ status, json: { detail: WINDOW_REASON } }))
      await page.goto('/workloads/pods?cluster=self')
      await expect(page.getByTestId('goto-open')).toBeVisible() // the layout listens for the key from here
      await page.keyboard.press(await keyOf(page))
      await page.getByTestId('goto-input').fill('kube')
      const note = page.getByTestId('goto-note-pods')
      await expect(note).toBeVisible({ timeout: 20_000 })
      const layer = layerOf(await ask(page, sent), 'GoToWindow')
      expect(layer, 'the Go to window sends a layer').toBeTruthy()
      const notes = Object.values((layer!.data?.notes ?? {}) as Record<string, string>)
      expect(notes.some((n) => n.startsWith(`${state}:`)), `the layer says ${state}: ${JSON.stringify(layer!.data)}`).toBe(true)
    })

    test(`YAML save preview: a ${state} read is said as ${state} with its reason, not as no changes`, async ({ page }) => {
      test.setTimeout(120_000)
      const sent = await captureFloating(page)
      await page.route(/\/api\/v1\/cluster\/resources\/yaml\/preview(\?|$)/, (route) => route.fulfill({ status, json: { detail: WINDOW_REASON } }))
      await page.goto('/cluster/configmaps?cluster=self&namespace=kube-system&detail=ConfigMap/kube-system/kube-root-ca.crt')
      await page.getByRole('button', { name: 'YAML', exact: true }).click()
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      await page.locator('.monaco-editor').first().click()
      await page.keyboard.type('# e2e edit\n')
      await page.getByTestId('yaml-preview-open').click()
      await expect(page.getByTestId('yaml-preview-failed')).toBeVisible({ timeout: 20_000 })
      const layer = layerOf(await ask(page, sent), 'YamlPreview')
      expect(layer, 'the preview window sends a layer').toBeTruthy()
      expect(layer!.data?.changes, 'a failed read is not "changes: none"').toBeUndefined()
      expect(layer!.data?.[state], `the layer holds the ${state} read`).toBeTruthy()
    })
  }

  test('bulk window: a refused delete is a failed row with its reason, not done, and the layer counts it', async ({ page }) => {
    test.setTimeout(180_000)
    const stamp = Date.now().toString(36)
    const ns = `e2e-ai-bulk-${stamp}`
    const names = ['bulk-a', 'bulk-b']
    const kubeconfig = execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' })
    const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ai-bulk-')), 'kubeconfig')
    fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
    const kubectl = (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
    kubectl(`create namespace ${ns}`)
    try {
      for (const n of names) kubectl(`-n ${ns} run ${n} --image=registry.k8s.io/pause:3.10 --restart=Never`)
      const sent = await captureFloating(page)
      // every delete of a pod of this run's namespace is answered here: none reaches the cluster
      await page.route(new RegExp(`/api/v1/cluster/namespaces/${ns}/pods/[^/?]+(\\?|$)`), (route) =>
        route.request().method() === 'DELETE' ? route.fulfill({ status: 403, json: { detail: WINDOW_REASON } }) : route.fallback())
      await page.goto(`/workloads/pods?cluster=self&namespace=${ns}`)
      for (const n of names) await expect(page.getByRole('cell', { name: n, exact: true })).toBeVisible({ timeout: 30_000 })
      await page.getByTestId('bulk-check-page').check()
      await page.getByTestId('bulk-delete').click()
      const dialog = page.getByTestId('bulk-dialog')
      await dialog.getByTestId('bulk-type-count').fill(String(names.length))
      await dialog.getByTestId('bulk-confirm').click()
      await expect(dialog).toContainText(WINDOW_REASON, { timeout: 60_000 })
      await expect(dialog).not.toContainText(`${names.length} of ${names.length} done`)
      const layer = layerOf(await ask(page, sent), 'BulkActionDialog')
      expect(layer, 'the bulk window sends a layer').toBeTruthy()
      expect(layer!.data?.failed, 'both rows failed').toBe(names.length)
      expect(layer!.data?.done, 'none is done').toBe(0)
      expect(JSON.stringify(layer!.data?.failures)).toContain('e2e stand-in')
    } finally {
      kubectl(`delete namespace ${ns} --ignore-not-found --wait=false`)
    }
  })
})
