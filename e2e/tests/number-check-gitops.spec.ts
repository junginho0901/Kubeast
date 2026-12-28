import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'
import { runKind } from './kind-names'

// The GitOps screens' numbers are the cluster's, on test2: Argo CD Applications, Flux objects and Argo Rollouts. No
// controller runs there: small CRDs of the real group, version and plural (labelled as this test's) and objects whose
// status is written by hand — healthy, failing, warning, unknown, in progress, suspended and with no status at all.
// Each screen's total, chips, rows (namespace, name, the status words) and their order (problems first) are worked out
// here from `kubectl get -o json`, never from the answer of the server. A cluster that already has one of the CRDs is
// left alone and the test skips. Everything this test made is removed by its label after, and leftovers of an earlier
// run at the start.

const CLUSTER = 'test2'
const LABEL = 'e2e-number-check'
const MARK = 'gitops'
const NS_A = 'e2e-gitops-num-a'
const NS_B = 'e2e-gitops-num-b'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = any

// a stopped test2 leaves this empty and the tests skip, instead of the whole run failing to load this file
const kc = (() => { try { return execSync(`kind get kubeconfig --name ${runKind(CLUSTER)}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) } catch { return '' } })()
const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-number-gitops-')), 'kubeconfig')
fs.writeFileSync(kcPath, kc, { mode: 0o600 })
const kubectl = (args: string, input?: string) =>
  execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim()

// ── the kinds the screens read (k8s-service gitopsKinds) ─────────────────────────────────────────────────────────────

type Kind = { tool: 'argocd' | 'flux' | 'rollouts'; group: string; version: string; plural: string; singular: string; kind: string }
const KINDS: Kind[] = [
  { tool: 'argocd', group: 'argoproj.io', version: 'v1alpha1', plural: 'applications', singular: 'application', kind: 'Application' },
  { tool: 'flux', group: 'kustomize.toolkit.fluxcd.io', version: 'v1', plural: 'kustomizations', singular: 'kustomization', kind: 'Kustomization' },
  { tool: 'flux', group: 'helm.toolkit.fluxcd.io', version: 'v2', plural: 'helmreleases', singular: 'helmrelease', kind: 'HelmRelease' },
  { tool: 'flux', group: 'source.toolkit.fluxcd.io', version: 'v1', plural: 'gitrepositories', singular: 'gitrepository', kind: 'GitRepository' },
  { tool: 'flux', group: 'source.toolkit.fluxcd.io', version: 'v1', plural: 'ocirepositories', singular: 'ocirepository', kind: 'OCIRepository' },
  { tool: 'flux', group: 'source.toolkit.fluxcd.io', version: 'v1', plural: 'helmrepositories', singular: 'helmrepository', kind: 'HelmRepository' },
  { tool: 'flux', group: 'source.toolkit.fluxcd.io', version: 'v1', plural: 'buckets', singular: 'bucket', kind: 'Bucket' },
  { tool: 'rollouts', group: 'argoproj.io', version: 'v1alpha1', plural: 'rollouts', singular: 'rollout', kind: 'Rollout' },
]
const crdName = (k: Kind) => `${k.plural}.${k.group}`
const crd = (k: Kind): Obj => ({
  apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition',
  metadata: { name: crdName(k), labels: { [LABEL]: MARK } },
  spec: {
    group: k.group, scope: 'Namespaced', names: { plural: k.plural, singular: k.singular, kind: k.kind },
    versions: [{ name: k.version, served: true, storage: true, schema: { openAPIV3Schema: { type: 'object', 'x-kubernetes-preserve-unknown-fields': true } } }],
  },
})

// ── the objects ──────────────────────────────────────────────────────────────────────────────────────────────────────

const obj = (k: Kind, ns: string, name: string, spec: Obj = {}, status?: Obj): Obj => ({
  apiVersion: `${k.group}/${k.version}`, kind: k.kind, metadata: { name, namespace: ns, labels: { [LABEL]: MARK } }, spec,
  ...(status === undefined ? {} : { status }),
})
const K = (kind: string) => KINDS.find((k) => k.kind === kind)!
const app = (ns: string, name: string, spec: Obj, status?: Obj) => obj(K('Application'), ns, name, { project: 'shop', ...spec }, status)
const st = (sync?: string, health?: string, more: Obj = {}) => ({ ...(sync ? { sync: { status: sync, revision: 'main' } } : {}), ...(health ? { health: { status: health } } : {}), ...more })
const cond = (type: string, status: string, reason?: string) => ({ type, status, ...(reason ? { reason } : {}), message: `${type} ${status}` })

const ARGO = [
  app(NS_A, 'a01-healthy', { project: 'shop' }, st('Synced', 'Healthy')),
  app(NS_A, 'a02-outofsync', { project: 'shop' }, st('OutOfSync', 'Healthy')),
  app(NS_A, 'a03-degraded', { project: 'pay' }, st('OutOfSync', 'Degraded')),
  app(NS_A, 'a04-progressing', { project: 'pay' }, st('Synced', 'Progressing')),
  app(NS_B, 'a05-suspended', { project: 'shop' }, st('Synced', 'Suspended')),
  app(NS_B, 'a06-missing', { project: 'shop' }, st('OutOfSync', 'Missing')),
  app(NS_A, 'a07-unknown', { project: 'pay' }, st('Synced', 'Unknown')),
  app(NS_B, 'a08-nostatus', { project: 'pay' }),
  app(NS_A, 'a09-opfailed', { project: 'shop' }, st('Synced', 'Healthy', { operationState: { phase: 'Failed', message: 'sync failed' } })),
  app(NS_B, 'a10-opdone', { project: 'shop' }, st('Synced', 'Healthy', { operationState: { phase: 'Succeeded' } })),
]

const ks = (ns: string, name: string, spec: Obj, status?: Obj) => obj(K('Kustomization'), ns, name, spec, status)
const FLUX = [
  ks(NS_A, 'f01-ready', {}, { conditions: [cond('Ready', 'True', 'ReconciliationSucceeded')] }),
  ks(NS_A, 'f02-failed', {}, { conditions: [cond('Ready', 'False', 'BuildFailed')] }),
  ks(NS_A, 'f03-retrying', {}, { conditions: [cond('Ready', 'False', 'ReconciliationFailed'), cond('Reconciling', 'True', 'ProgressingWithRetry')] }),
  ks(NS_B, 'f04-suspended', { suspend: true }, { conditions: [cond('Ready', 'True', 'ReconciliationSucceeded')] }),
  ks(NS_B, 'f05-nostatus', {}),
  ks(NS_B, 'f06-applying', {}, { conditions: [cond('Ready', 'True', 'ReconciliationSucceeded'), cond('Reconciling', 'True', 'Progressing')] }),
  // Ready Unknown while Reconciling is how Flux reports a first or running reconcile: in progress, so a warning
  ks(NS_A, 'f07-progress', {}, { conditions: [cond('Ready', 'Unknown', 'Progressing'), cond('Reconciling', 'True', 'Progressing')] }),
  ks(NS_B, 'f08-firstrun', {}, { conditions: [cond('Reconciling', 'True', 'Progressing')] }),
  obj(K('HelmRelease'), NS_A, 'h01-ready', { chart: { spec: { sourceRef: { kind: 'HelmRepository', name: 'charts' } } } }, { conditions: [cond('Ready', 'True', 'InstallSucceeded')] }),
  obj(K('HelmRelease'), NS_B, 'h02-failed', {}, { conditions: [cond('Ready', 'False', 'InstallFailed')] }),
  obj(K('GitRepository'), NS_A, 'g01-ready', { url: 'https://example.invalid/repo.git' }, { conditions: [cond('Ready', 'True', 'Succeeded')] }),
  obj(K('GitRepository'), NS_B, 'g02-failed', { url: 'https://example.invalid/other.git' }, { conditions: [cond('Ready', 'False', 'AuthenticationFailed')] }),
  obj(K('OCIRepository'), NS_B, 'o01-suspended', { suspend: true }),
]

const ro = (ns: string, name: string, spec: Obj, status?: Obj) => obj(K('Rollout'), ns, name, spec, status)
const canary = (steps: number) => ({ strategy: { canary: { steps: Array.from({ length: steps }, () => ({ setWeight: 20 })) } } })
const ROLLOUTS = [
  ro(NS_A, 'r01-healthy', { replicas: 3, ...canary(3) }, { phase: 'Healthy', readyReplicas: 3, currentStepIndex: 3 }),
  ro(NS_A, 'r02-progressing', { replicas: 4, ...canary(4) }, { phase: 'Progressing', readyReplicas: 2, currentStepIndex: 1, canary: { weights: { canary: { weight: 25 } } } }),
  ro(NS_B, 'r03-paused', { replicas: 2, ...canary(2) }, { phase: 'Paused', readyReplicas: 2, currentStepIndex: 0, message: 'CanaryPauseStep' }),
  ro(NS_B, 'r04-degraded', { replicas: 2, strategy: { blueGreen: {} } }, { phase: 'Degraded', readyReplicas: 0, message: 'ProgressDeadlineExceeded' }),
  ro(NS_A, 'r05-nophase', { replicas: 2, strategy: { blueGreen: {} } }, { readyReplicas: 1 }),
  ro(NS_B, 'r06-nostatus', {}),
  ro(NS_B, 'r07-bluegreen', { strategy: { blueGreen: {} } }, { phase: 'Healthy', readyReplicas: 1 }),
]

// ── what each screen must show, from the objects as the cluster holds them ───────────────────────────────────────────

type Stage = 'critical' | 'warning' | 'unknown' | 'ok'
const RANK: Record<Stage, number> = { critical: 3, warning: 2, unknown: 1, ok: 0 }
const worst = (a: Stage, b: Stage): Stage => (RANK[b] > RANK[a] ? b : a)

type Want = { ns: string; name: string; stage: Stage; cells: Record<string, string>; chips: Record<string, string> }

const ARGO_SYNC: Record<string, Stage> = { Synced: 'ok', OutOfSync: 'warning' }
const ARGO_HEALTH: Record<string, Stage> = { Healthy: 'ok', Progressing: 'warning', Suspended: 'warning', Missing: 'warning', Degraded: 'critical' }
function argoWant(o: Obj): Want {
  const sync = o.status?.sync?.status || 'Unknown'
  const health = o.status?.health?.status || 'Unknown'
  const phase = o.status?.operationState?.phase ?? ''
  let stage = worst(ARGO_SYNC[sync] ?? 'unknown', ARGO_HEALTH[health] ?? 'unknown')
  if (phase === 'Failed' || phase === 'Error') stage = 'critical'
  return { ns: o.metadata.namespace, name: o.metadata.name, stage, cells: { project: o.spec?.project ?? '', sync, health, operation: phase }, chips: { sync, health } }
}

function fluxWant(o: Obj): Want {
  const conds: Obj[] = o.status?.conditions ?? []
  const ready = conds.find((c) => c.type === 'Ready')
  const reconciling = conds.some((c) => c.type === 'Reconciling' && c.status === 'True')
  const suspended = o.spec?.suspend === true
  const status = ready?.status || 'Unknown'
  let stage: Stage = 'unknown'
  if (ready && status === 'False') stage = 'critical' // also while Flux tries it again
  else if (reconciling || suspended) stage = 'warning'
  else if (ready && status === 'True') stage = 'ok'
  return {
    ns: o.metadata.namespace, name: o.metadata.name, stage,
    cells: { kind: o.kind, ready: status, reason: ready?.reason ?? '', suspended: suspended ? 'Yes' : 'No' }, chips: { ready: status },
  }
}

const ROLLOUT_STAGE: Record<string, Stage> = { Healthy: 'ok', Progressing: 'warning', Paused: 'warning', Degraded: 'critical' }
function rolloutWant(o: Obj): Want {
  const phase = o.status?.phase ?? ''
  const c = o.spec?.strategy?.canary
  const steps: unknown[] = c?.steps ?? []
  const weight = o.status?.canary?.weights?.canary?.weight
  return {
    ns: o.metadata.namespace, name: o.metadata.name, stage: ROLLOUT_STAGE[phase] ?? 'unknown',
    cells: {
      strategy: c ? 'canary' : o.spec?.strategy?.blueGreen ? 'blueGreen' : '',
      phase,
      step: c && steps.length ? `${o.status?.currentStepIndex ?? 0}/${steps.length}` : '',
      weight: typeof weight === 'number' ? `${weight}%` : '',
      replicas: `${o.status?.readyReplicas ?? 0}/${o.spec?.replicas ?? 1}`,
    },
    chips: { phase: phase || 'Unknown' },
  }
}

const TOOLS = {
  argocd: { path: '/gitops/argocd', want: argoWant, facets: ['sync', 'health'] },
  flux: { path: '/gitops/flux', want: fluxWant, facets: ['ready'] },
  rollouts: { path: '/gitops/rollouts', want: rolloutWant, facets: ['phase'] },
} as const

// what the cluster holds of the tool's kinds in this test's namespaces
function wanted(tool: keyof typeof TOOLS): Want[] {
  const out: Want[] = []
  for (const k of KINDS.filter((x) => x.tool === tool)) {
    const items: Obj[] = JSON.parse(kubectl(`get ${crdName(k)} -A -o json`)).items
    for (const o of items) if ([NS_A, NS_B].includes(o.metadata.namespace)) out.push(TOOLS[tool].want(o))
  }
  return out
}
const problemsFirst = (rows: Want[]) =>
  [...rows].sort((a, b) => RANK[b.stage] - RANK[a.stage] || (a.ns < b.ns ? -1 : a.ns > b.ns ? 1 : 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

// ── the screen ───────────────────────────────────────────────────────────────────────────────────────────────────────

type Shown = { rows: { stage: string; cells: Record<string, string> }[]; chips: Record<string, Record<string, string>>; total: string }
const readScreen = (page: Page): Promise<Shown> =>
  page.evaluate(() => {
    const root = document.querySelector('[data-testid="gitops-page"]')!
    const heads = [...root.querySelectorAll('thead th')].map((th) => th.getAttribute('data-col') ?? '')
    const rows = [...root.querySelectorAll('tbody tr[data-stage]')].map((tr) => ({
      stage: tr.getAttribute('data-stage') ?? '',
      cells: Object.fromEntries([...tr.querySelectorAll('td')].map((td, i) => [heads[i], (td.textContent ?? '').trim()])),
    }))
    const chips: Record<string, Record<string, string>> = {}
    for (const g of root.querySelectorAll('[data-testid^="facets-"]')) {
      const id = g.getAttribute('data-testid')!.slice('facets-'.length)
      chips[id] = Object.fromEntries([...g.querySelectorAll('button')].map((b) => {
        const count = b.querySelector('.chip-count')
        const value = b.querySelector('.chip-label > span:not(.chip-count)')
        return [(value?.textContent ?? '').trim(), (count?.textContent ?? '').trim()]
      }))
    }
    return { rows, chips, total: (root.querySelector('[data-testid="list-pager"]')?.textContent ?? '').trim() }
  })

// what differs between the screen and the cluster now: [] when they agree
function diff(tool: keyof typeof TOOLS, shown: Shown, want: Want[]): string[] {
  const out: string[] = []
  const key = (w: { ns: string; name: string }) => `${w.ns}/${w.name}`
  const shownRows = shown.rows.map((r) => ({ ns: r.cells.namespace, name: r.cells.name, stage: r.stage, cells: r.cells }))
  const m = /of (\d+)/.exec(shown.total)
  if (!m || Number(m[1]) !== want.length) out.push(`total: screen "${shown.total}", cluster ${want.length}`)
  if (shownRows.length !== want.length) out.push(`row count: screen ${shownRows.length}, cluster ${want.length}`)
  const gotNames = shownRows.map(key).sort()
  const wantNames = want.map(key).sort()
  if (JSON.stringify(gotNames) !== JSON.stringify(wantNames)) out.push(`rows: screen ${JSON.stringify(gotNames)}, cluster ${JSON.stringify(wantNames)}`)
  for (const w of want) {
    const r = shownRows.find((x) => key(x) === key(w))
    if (!r) continue
    for (const [col, value] of Object.entries(w.cells)) if (r.cells[col] !== value) out.push(`${key(w)} · ${col}: screen "${r.cells[col]}", cluster "${value}"`)
    if (r.stage !== w.stage) out.push(`${key(w)} · stage: screen ${r.stage}, cluster ${w.stage}`)
  }
  const order = (rows: { ns: string; name: string }[]) => rows.map(key)
  const gotOrder = order(shownRows)
  const wantOrder = order(problemsFirst(want))
  if (JSON.stringify(gotOrder) !== JSON.stringify(wantOrder)) out.push(`order: screen ${JSON.stringify(gotOrder)}, cluster ${JSON.stringify(wantOrder)}`)
  for (const id of TOOLS[tool].facets) {
    const counts: Record<string, string> = {}
    for (const w of want) counts[w.chips[id]] = String(Number(counts[w.chips[id]] ?? 0) + 1)
    const sorted = (c: Record<string, string> | undefined) => JSON.stringify(Object.entries(c ?? {}).sort())
    if (sorted(shown.chips[id]) !== sorted(counts)) out.push(`${id} chips: screen ${sorted(shown.chips[id])}, cluster ${sorted(counts)}`)
  }
  return out
}

const registeredOn = async (page: Page, id: string) => {
  const body = await (await page.request.get('/api/v1/clusters')).json()
  return (Array.isArray(body) ? body : body.items ?? []).some((c: Obj) => c.id === id)
}

// The server keeps a cluster's API discovery for a minute (apiResourcesTTL, k8s resources_discovery.go) and reads it again
// at once only for a type it does not know and at most once a second. So after the CRDs are made, wait until the answer
// names every kind of the tool as served and holds the objects; this reads nothing but readiness, the numbers come from kubectl.
async function waitServed(page: Page, tool: keyof typeof TOOLS, count: number) {
  await expect.poll(async () => {
    const res = await page.request.get(`/api/v1/cluster/gitops/${tool}?cluster=${CLUSTER}`)
    if (!res.ok()) return `status ${res.status()}`
    const body = await res.json()
    const unserved = (body.kinds ?? []).filter((k: Obj) => !k.served).map((k: Obj) => k.crd)
    return unserved.length === 0 && body.total === count ? 'ready' : `unserved ${JSON.stringify(unserved)}, total ${body.total}`
  }, { timeout: 120_000, intervals: [2000], message: `${tool}: the server's discovery sees the new CRDs` }).toBe('ready')
}

// ── the cluster ──────────────────────────────────────────────────────────────────────────────────────────────────────

function cleanUp() {
  kubectl(`delete crd -l ${LABEL}=${MARK} --ignore-not-found --wait=true --timeout=120s`)
  kubectl(`delete namespace -l ${LABEL}=${MARK} --ignore-not-found --wait=true --timeout=180s`)
}

let skipReason = ''
let ready = false

test.describe('number check — GitOps screens', () => {
  test.beforeAll(() => {
    test.setTimeout(300_000)
    if (!kc) {
      skipReason = `needs the kind cluster ${CLUSTER} (kind get kubeconfig gave nothing)`
      return
    }
    cleanUp() // leftovers of an earlier run carry the label; nothing else is touched
    const present = KINDS.map(crdName).filter((n) => kubectl(`get crd ${n} --ignore-not-found -o name`) !== '')
    if (present.length) {
      skipReason = `${CLUSTER} already has ${present.join(', ')}: not this test's, so it is left alone`
      return
    }
    const namespaces = [NS_A, NS_B].map((name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { [LABEL]: MARK } } }))
    kubectl('apply -f -', JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [...namespaces, ...KINDS.map(crd)] }))
    kubectl(`wait --for=condition=established crd -l ${LABEL}=${MARK} --timeout=60s`)
    const objects = JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [...ARGO, ...FLUX, ...ROLLOUTS] })
    for (let attempt = 1; ; attempt++) {
      try {
        kubectl('apply -f -', objects)
        break
      } catch (e) {
        if (attempt >= 8) throw e
        execSync('sleep 2')
      }
    }
    ready = true
  })

  test.afterAll(() => {
    if (kc) cleanUp()
  })

  const open = async (page: Page, tool: keyof typeof TOOLS) => {
    test.skip(!!skipReason, skipReason)
    test.skip(!(await registeredOn(page, CLUSTER)), `needs the kind cluster ${CLUSTER}, registered as ${CLUSTER}`)
    expect(ready, 'the fixture was made').toBe(true)
    await page.context().addInitScript(() => localStorage.setItem('kubeast.listPageSize', '100'))
    await page.setViewportSize({ width: 2560, height: 1200 })
    await waitServed(page, tool, wanted(tool).length)
    await page.goto(`${TOOLS[tool].path}?cluster=${CLUSTER}`)
    await expect(page.locator('[data-testid="gitops-page"] tbody tr[data-stage]').first()).toBeVisible({ timeout: 30_000 })
  }

  for (const tool of ['argocd', 'flux', 'rollouts'] as const) {
    test(`${TOOLS[tool].path}: total, chips, rows, status words and order are the cluster's`, async ({ page }) => {
      test.setTimeout(240_000)
      await open(page, tool)
      const want = wanted(tool)
      expect(want.length, 'the fixture holds objects of every stage').toBeGreaterThan(5)
      expect(new Set(want.map((w) => w.stage)).size, 'every stage is in the fixture').toBe(4)
      await expect.poll(async () => diff(tool, await readScreen(page), want), { timeout: 30_000, message: TOOLS[tool].path }).toEqual([])
    })
  }
})
