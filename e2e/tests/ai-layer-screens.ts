import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Page } from '@playwright/test'

import { moduleContract, moduleHrefs, screenHrefs, sidebarHrefs } from './sidebar'

// The screens the floating chat's checks open (floating-context.spec.ts, ai-layers-every-screen.spec.ts), read from the
// app's own sidebar config: every `href` in the console module's menus (sidebar.ts), the entries a feature or a
// permission shows included, and those of the modules the run turned on (E2E_MODULES_ON, sidebar.ts moduleHrefs). A screen added to the sidebar is checked from then on, unless ai-layer-exempt.json names
// it with a reason and a PR.

export type AILayerExemption = { path: string; reason: string; pr: string }

type ExemptFile = { screens: AILayerExemption[]; readsNothing: AILayerExemption[] }
const readExemptFile = (): ExemptFile => JSON.parse(readFileSync(join(__dirname, 'ai-layer-exempt.json'), 'utf8')) as ExemptFile

function readExemptions(): AILayerExemption[] {
  const raw = readExemptFile()
  // the console's sidebar and the screens of every module, turned on in this run or not
  const modules = readdirSync(join(__dirname, '../../frontend/src/modules'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'console' && existsSync(moduleContract(d.name))).map((d) => d.name)
  const listed = new Set([...sidebarHrefs(), ...modules.flatMap((m) => moduleHrefs(m))])
  for (const e of [...raw.screens, ...raw.readsNothing]) {
    if (!e.path?.startsWith('/') || !e.reason?.trim() || !e.pr?.trim()) {
      throw new Error(`an ai-layer exemption names a path, a reason and a PR: ${JSON.stringify(e)}`)
    }
    if (!listed.has(e.path)) throw new Error(`ai-layer-exempt.json names ${e.path}, which the sidebar no longer lists: take it out`)
  }
  return raw.screens
}

// The screens that send nothing to the floating chat by rule.
export const AI_LAYER_EXEMPT = readExemptions()

// The screens that are opened and checked but read nothing they show, so a refusal or a failure of a read has nothing to
// say there (the only exception to "a refused or failed read is told by a notice or a layer", each with its reason and PR).
export const AI_LAYER_READS_NOTHING: AILayerExemption[] = readExemptFile().readsNothing

// The sidebar's screens the floating chat must be sent data for.
export const aiLayerScreens = (): string[] => screenHrefs().filter((href) => !AI_LAYER_EXEMPT.some((e) => e.path === href))

// The screens whose reads a refusal or failure has nothing to change
export const readsNothing = (href: string): boolean => AI_LAYER_READS_NOTHING.some((e) => e.path === href.split('?')[0])

// The second cluster of the dev install (`default`) has Kyverno, metrics-server and OpenCost; `self` has the rest.
const ON_DEFAULT = new Set(['/security/policyreports', '/monitoring', '/cost'])
export const clusterFor = (href: string): string => (ON_DEFAULT.has(href.split('?')[0]) ? 'default' : 'self')

// the cluster goes in the query, before a #section
export const visitUrl = (href: string, cluster: string): string => {
  const [address, ...section] = href.split('#')
  return `${address}${address.includes('?') ? '&' : '?'}cluster=${cluster}${section.length ? `#${section.join('#')}` : ''}`
}

// The dashboards module's screens that read a store: with no source on the cluster they read nothing (a grey line), and
// Explore and the signal screens read none before a query is run, so the stand-in states would have nothing to answer.
// These are held on a cluster that has every source (what the cluster has is stood in on the features and the Prometheus
// status, as signal-screens.spec.ts does) and the query is run from the address (`expr`, which Explore runs on opening).
const STORE_SCREENS: Record<string, Record<string, string>> = {
  '/explore': { store: 'prometheus', expr: 'up' },
  '/metrics': { expr: 'up' },
  '/logs': { expr: '{namespace="default"}' },
  '/traces': { expr: '{}' },
  '/profiles': {},
  '/coverage': {},
}
const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const PROM_STATUS = /\/api\/v1\/cluster\/prometheus\/status(\?|$)/
const withSources = new WeakSet<Page>()

async function standInSources(page: Page, cluster: string): Promise<void> {
  if (withSources.has(page)) return
  withSources.add(page)
  await page.route(FEATURES, async (route) => {
    const res = await route.fetch()
    const f = await res.json()
    await route.fulfill({
      response: res,
      json: {
        ...f,
        prometheus: { ...(f.prometheus ?? {}), enabled: true },
        logSearch: { ...(f.logSearch ?? {}), enabled: true, clusters: [cluster], backend: 'loki' },
        traceStore: { ...(f.traceStore ?? {}), enabled: true, clusters: [cluster], backend: 'tempo' },
        profileStore: { ...(f.profileStore ?? {}), enabled: true, clusters: [cluster] },
      },
    })
  })
  await page.route(PROM_STATUS, (route) => route.fulfill({ json: { available: true, source: 'proxy' } }))
}

// The data the query screens are answered with in the `data` state: a mark that shows on the screen where the answer's
// series, lines and traces are named, and so tells whether the answer reached it.
export const DATA_MARK = 'e2e-ai-layers-data'
export const DATA_SCREENS = new Set(['/explore', '/metrics', '/logs', '/traces'])
const DATA_ROUTES: [RegExp, (now: number) => unknown][] = [
  [/\/prometheus\/query_range(\?|$)/, (n) => ({ available: true, results: [{ metric: { pod: DATA_MARK }, points: [{ t: n - 120, v: 1 }, { t: n - 60, v: 2 }, { t: n, v: 3 }] }] })],
  [/\/prometheus\/query(\?|$)/, (n) => ({ available: true, results: [{ metric: { pod: DATA_MARK }, value: 3, points: [{ t: n, v: 3 }] }] })],
  [/\/logsearch\/query(\?|$)/, (n) => ({ lines: [{ ts: new Date(n * 1000).toISOString(), namespace: 'default', pod: DATA_MARK, container: 'app', line: `${DATA_MARK} line` }], truncated: false, bytes: 40 })],
  [/\/logsearch\/logql(\?|$)/, (n) => ({ resultType: 'matrix', series: [{ metric: { pod: DATA_MARK }, points: [{ t: n - 60, v: 1 }, { t: n, v: 2 }] }], seriesTotal: 1 })],
  [/\/traces\/search(\?|$)/, (n) => ({ traces: [{ traceId: '0123456789abcdef0123456789abcdef', matched: 1, spans: [{ spanId: '0123456789abcdef', name: `${DATA_MARK} span`, start: new Date(n * 1000).toISOString(), durationMs: 12, attributes: { 'service.name': DATA_MARK } }] }] })],
  [/\/traces\/metrics(\?|$)/, (n) => ({ series: [{ metric: { service: DATA_MARK }, points: [{ t: n - 60, v: 1 }, { t: n, v: 2 }] }], seriesTotal: 1 })],
]
// The sources the cluster does not have, answered "not installed" the way their status reads do (a screen's own status read)
export const ABSENT_SCREENS: Record<string, [RegExp, unknown]> = {
  '/cost': [/\/api\/v1\/cluster\/cost\/status(\?|$)/, { available: false, message: 'e2e stand-in: OpenCost is not installed (ai-layers)' }],
  '/security/policyreports': [/\/api\/v1\/cluster\/policyreports\/status(\?|$)/, { installed: false }],
}

// Answers the reads of `rules` with their stand-in, every other read the cluster's: the hits are the reads answered.
export async function standInAnswers(page: Page, rules: [RegExp, () => unknown][]): Promise<{ hits: string[]; lastHit: number; lift: () => Promise<void> }> {
  const s = { hits: [] as string[], lastHit: 0, lift: async () => {} }
  const handlers: [RegExp, Parameters<Page['route']>[1]][] = rules.map(([re, body]) => [re, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    s.hits.push(new URL(route.request().url()).pathname)
    s.lastHit = Date.now()
    await route.fulfill({ json: body() }).catch(() => {})
  }])
  for (const [re, h] of handlers) await page.route(re, h)
  s.lift = async () => { for (const [re, h] of handlers) await page.unroute(re, h) }
  return s
}
export const dataRules = (): [RegExp, () => unknown][] => DATA_ROUTES.map(([re, body]) => [re, () => body(Math.floor(Date.now() / 1000))])

// What a screen needs done after it opens before it shows anything to tell: Advanced Search shows results, and sends its
// layer, once something is searched — `true`, which every object read matches, so its gaps ("N failed", "the first N
// only") and its 0 of an empty read are held as its results are (as number-check-search.spec.ts types it).
export const SEARCH_QUERY = 'true'
export async function prepareScreen(page: Page, href: string): Promise<void> {
  if (href.split('?')[0] === '/cluster/network-path') return traceSomething(page)
  const path = href.split(/[?#]/)[0]
  // The App map reads nothing until an app is named in its address (the Service map's box or a workload's drawer leads there): open it on one
  if (path === '/app-map') {
    const cluster = new URL(page.url()).searchParams.get('cluster') ?? 'self'
    await page.goto(`${path}?${new URLSearchParams({ namespace: 'kube-system', kind: 'Deployment', name: 'coredns', cluster })}`)
    return
  }
  const run = STORE_SCREENS[path]
  if (run) {
    const cluster = new URL(page.url()).searchParams.get('cluster') ?? 'self'
    await standInSources(page, cluster)
    await page.goto(`${path}?${new URLSearchParams({ cluster, ...run })}`)
    return
  }
  if (path !== '/cluster/search') return
  await page.locator('main .monaco-editor').first().click({ timeout: 20_000 })
  await page.keyboard.type(SEARCH_QUERY)
}

// A screen a chart switch hides (the menu entry and the address, features.<name>.enabled of /cluster/features) is NotFound
// on an install with the switch off, so the check does not ask it for data there; with the switch on it is checked as
// any other. A read of the features that fails is not "off": the screen is checked and fails if it is not there.
const SWITCH_OF: Record<string, string> = { '/cluster/network-path': 'networkPath' }
export async function switchedOff(page: Page, href: string, cluster: string): Promise<boolean> {
  const name = SWITCH_OF[href.split('?')[0]]
  if (!name) return false
  const res = await page.request.get(`/api/v1/cluster/features?cluster=${cluster}`, { failOnStatusCode: false })
  if (!res.ok()) return false
  return (await res.json())?.[name]?.enabled !== true
}

// Network Path reads nothing until Trace is pressed: trace the Service every cluster has (default/kubernetes), then wait for
// the answer or the refusal or failure the screen draws, so the layers are held with the read made. The screen's refusal
// and failure are path-refused and path-error (ai-layers-every-screen.spec.ts reads them as its notices).
async function traceSomething(page: Page): Promise<void> {
  await page.getByTestId('path-kind').click({ timeout: 30_000 })
  await page.getByRole('option', { name: 'Service', exact: true }).click()
  await page.getByTestId('path-namespace').fill('default')
  await page.getByTestId('path-name').fill('kubernetes')
  await page.getByTestId('path-trace').click()
  await page.locator('[data-testid="path-result"], [data-testid="path-error"], [data-testid="path-refused"]').first().waitFor({ timeout: 20_000 })
}
