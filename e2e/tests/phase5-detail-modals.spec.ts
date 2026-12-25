import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'
import { runKind } from './kind-names'

// Phase 5 detail 모달 강화 + wsMultiplexer fix + 페이지네이션.
// Each drawer is opened on `self` (the kind cluster itself) and its counts are compared with what kubectl reads
// from the same cluster.

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-phase5-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string, input?: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim()
}
const kubectl = kubectlFor('kubeast')

const DRAWER = '[data-testid="resource-drawer"]'

type Pod = { metadata: { name: string }; spec: Record<string, any>; status?: { phase?: string } }
const pods = (ns: string): Pod[] => JSON.parse(kubectl(`-n ${ns} get pods -o json`)).items

// The list on `self` once its rows are in, searched for `name`; the drawer of that row (in `namespace` when given).
async function openDrawer(page: Page, route: string, name: string, namespace?: string) {
  await page.goto(`${route}${route.includes('?') ? '&' : '?'}cluster=self`)
  await expect(page.locator('main tbody tr').first()).toBeVisible({ timeout: 30000 })
  const search = page.getByPlaceholder(/search|검색/i).first()
  if (await search.count()) await search.fill(name)
  let row = page.locator('main tbody tr').filter({ has: page.getByRole('cell', { name, exact: true }) })
  if (namespace) row = row.filter({ has: page.locator(`td[title="${namespace}"]`) })
  await row.first().getByRole('cell', { name, exact: true }).click({ timeout: 20000 })
  const drawer = page.locator(DRAWER).last()
  await expect(drawer).toContainText(name, { timeout: 20000 })
  return drawer
}

// "<label> (N)" in the drawer, once the watch-fed count has settled on `expected`
async function expectCount(page: Page, label: string, expected: number) {
  await expect(page.locator(DRAWER).last().locator(`text=/${label} \\(\\d+\\)/`).first()).toHaveText(new RegExp(`${label} \\(${expected}\\)`), { timeout: 30000 })
}

test.describe('Phase 5 — detail modal sections', () => {

  test('5.2 + backend fix — Service Matching Pods 가 selector 매칭 Pod 만', async ({ page }) => {
    const expected = pods('kubeast').filter((p) => p.metadata.name.startsWith('ai-service-')).length
    test.skip(expected === 0, 'no ai-service pod on self')
    await openDrawer(page, '/network/services', 'ai-service', 'kubeast')
    await expectCount(page, 'Matching Pods', expected)
  })

  // a PriorityClass of the run that twelve pods no node takes use, so its drawer's pod list has a second page
  test('페이지네이션 — PriorityClass 하나를 쓰는 파드 12개', async ({ page }) => {
    const NAME = withUndo('e2e-p5-pc', (n) => kubectl(`delete namespace/${n} priorityclass/${n} --ignore-not-found --wait=false`))
    const pod = (i: number) => `apiVersion: v1\nkind: Pod\nmetadata: {name: ${NAME}-${String(i).padStart(2, '0')}, namespace: ${NAME}}\n` +
      `spec: {priorityClassName: ${NAME}, nodeSelector: {e2e-p5-pc: none}, containers: [{name: app, image: 'busybox:1.37'}]}`
    kubectl(`delete namespace/${NAME} priorityclass/${NAME} --ignore-not-found --timeout=120s`)
    kubectl('apply -f -', [`apiVersion: scheduling.k8s.io/v1\nkind: PriorityClass\nmetadata: {name: ${NAME}}\nvalue: 1000`,
      `apiVersion: v1\nkind: Namespace\nmetadata: {name: ${NAME}}`, ...Array.from({ length: 12 }, (_, i) => pod(i + 1))].join('\n---\n'))
    try {
      const total = pods(NAME).filter((p) => p.spec.priorityClassName === NAME).length
      expect(total).toBe(12)
      await openDrawer(page, '/cluster/priorityclasses', NAME)
      await expectCount(page, 'Used by Pods', total)
      await expect(page.locator(`text=/1-10 \\/ ${total}/`).first()).toBeVisible()
      await page.locator(DRAWER).last().locator('button:has-text("Next")').first().click()
      await expect(page.locator(`text=/11-\\d+ \\/ ${total}/`).first()).toContainText(`11-${total} / ${total}`)
    } finally {
      kubectl(`delete namespace/${NAME} priorityclass/${NAME} --ignore-not-found --wait=false`)
    }
  })

  test('5.4 — ConfigMap kube-root-ca.crt Used By Pods', async ({ page }) => {
    // the projected service-account volume of every pod that mounts its token
    const expected = pods('kubeast').filter((p) => (p.spec.volumes ?? []).some((v: any) =>
      (v.projected?.sources ?? []).some((s: any) => s.configMap?.name === 'kube-root-ca.crt'))).length
    await openDrawer(page, '/configuration/configmaps', 'kube-root-ca.crt', 'kubeast')
    await expectCount(page, 'Used by Pods', expected)
  })

  test('5.4 — ServiceAccount Effective Permissions (k8s-service)', async ({ page }) => {
    const verbs = kubectl(`get clusterrole kubeast-impersonator -o jsonpath='{.rules[*].verbs[*]}'`)
    test.skip(!verbs, 'kubeast-impersonator ClusterRole missing on self')
    const drawer = await openDrawer(page, '/security/serviceaccounts', 'k8s-service', 'kubeast')
    await expect(drawer.locator('text=/Effective permissions/').first()).toBeVisible({ timeout: 15000 })
    await expect(drawer).toContainText(verbs.split(' ')[0])
  })

  test('5.7 — RuntimeClass Used By Pods', async ({ page }) => {
    const all = JSON.parse(kubectl('get pods -A -o json')).items as Pod[]
    const expected = all.filter((p) => p.spec.runtimeClassName === 'e2e-fixture').length
    await openDrawer(page, '/cluster/runtimeclasses', 'e2e-fixture')
    await expectCount(page, 'Used by Pods', expected)
  })

  test('5.5 #2 — Namespace Resource Summary (kubeast) is what a ResourceQuota counts used', async ({ page }) => {
    // The sums the drawer shows, from the pods kubectl lists, in the drawer's format; they read 0 before (10-30). Only
    // the pods not finished count, each as Kubernetes computes its requests and limits (component-helpers PodRequests):
    // the app containers and sidecars, or a larger init container with the sidecars started before it, plus overhead.
    const quantity = (s: string | undefined, milli: boolean): number => {
      if (!s) return 0
      const units: Array<[string, number]> = [['Ki', 1024], ['Mi', 1024 ** 2], ['Gi', 1024 ** 3], ['Ti', 1024 ** 4], ['m', 0.001], ['k', 1e3], ['M', 1e6], ['G', 1e9], ['T', 1e12]]
      const u = units.find(([suffix]) => s.endsWith(suffix))
      const value = u ? parseFloat(s.slice(0, -u[0].length)) * u[1] : parseFloat(s)
      return milli ? value * 1000 : value
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const effective = (p: any, kind: 'requests' | 'limits', res: 'cpu' | 'memory') => {
      const milli = res === 'cpu'
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const of = (c: any) => quantity(c.resources?.[kind]?.[res], milli)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const regular = (p.spec.containers ?? []).reduce((s: number, c: any) => s + of(c), 0)
      let sidecars = 0
      let initMax = 0
      for (const c of p.spec.initContainers ?? []) {
        if (c.restartPolicy === 'Always') sidecars += of(c)
        else initMax = Math.max(initMax, of(c) + sidecars)
      }
      const total = Math.max(regular + sidecars, initMax)
      const overhead = quantity(p.spec.overhead?.[res], milli)
      return kind === 'limits' && total === 0 ? 0 : total + overhead
    }
    const list = pods('kubeast').filter((p) => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed')
    let cpuReq = 0, cpuLim = 0, memReq = 0, memLim = 0
    for (const p of list) {
      cpuReq += effective(p, 'requests', 'cpu')
      cpuLim += effective(p, 'limits', 'cpu')
      memReq += effective(p, 'requests', 'memory')
      memLim += effective(p, 'limits', 'memory')
    }
    expect(cpuReq, 'kubeast pods ask for CPU').toBeGreaterThan(0)
    const cpu = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} cores` : `${Math.round(m)}m`)
    const mem = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GiB` : `${(b / 1024 ** 2).toFixed(0)} MiB`)
    const drawer = await openDrawer(page, '/cluster/namespaces', 'kubeast')
    await expect(drawer.locator('text=/Resource summary/').first()).toHaveText(new RegExp(`\\b${list.length} pods`), { timeout: 30000 })
    const row = (name: string) => drawer.locator('tr').filter({ has: page.getByRole('cell', { name, exact: true }) }).first()
    await expect(row('CPU')).toHaveText(new RegExp(`CPU\\s*${cpu(cpuReq)}\\s*${cpu(cpuLim)}`))
    await expect(row('Memory')).toHaveText(new RegExp(`Memory\\s*${mem(memReq)}\\s*${mem(memLim)}`))
    const running = list.filter((p) => p.status?.phase === 'Running').length
    await expect(drawer).toContainText(`Running: ${running}`)
  })

  test('5.7 — ClusterRoleBinding Bound Pods (kubeast impersonator)', async ({ page }) => {
    const binding = 'kubeast-kubeast-impersonator'
    const sa = kubectl(`get clusterrolebinding ${binding} -o jsonpath='{.subjects[0].name}'`)
    test.skip(!sa, `${binding} missing on self`)
    const bound = pods('kubeast').filter((p) => p.spec.serviceAccountName === sa).map((p) => p.metadata.name)
    const drawer = await openDrawer(page, '/security/clusterrolebindings', binding)
    await expect(drawer.locator('text=/Subjects/').first()).toBeVisible({ timeout: 15000 })
    for (const name of bound) await expect(drawer).toContainText(name)
  })

  test('회귀 — Namespace 기존 Pods 페이지네이션 (kube-system)', async ({ page }) => {
    const expected = pods('kube-system').length
    await openDrawer(page, '/cluster/namespaces', 'kube-system')
    await expectCount(page, 'Pods', expected)
  })

  test('5.4 — Secret 의 Used By Pods / ServiceAccounts (kubeast-secrets)', async ({ page }) => {
    const expected = pods('kubeast').filter((p) => JSON.stringify(p.spec).includes('"kubeast-secrets"')).length
    test.skip(expected === 0, 'no pod reads kubeast-secrets on self')
    await openDrawer(page, '/configuration/secrets', 'kubeast-secrets', 'kubeast')
    await expectCount(page, 'Used by Pods', expected)
  })

  test('5.7 — PriorityClass system-cluster-critical Used By Pods (>0)', async ({ page }) => {
    const all = JSON.parse(kubectl('get pods -A -o json')).items as Pod[]
    const expected = all.filter((p) => p.spec.priorityClassName === 'system-cluster-critical').length
    test.skip(expected === 0, 'no system-cluster-critical pod on self')
    await openDrawer(page, '/cluster/priorityclasses', 'system-cluster-critical')
    await expectCount(page, 'Used by Pods', expected)
  })
})

// After a test that did not pass, the undos it registered with withUndo run as well: a test that times out has its
// request context and browser ended before its own finally runs, if it runs at all. Each undo is safe to run twice.
const undos: (() => unknown)[] = []
function withUndo<T>(value: T, undo: (value: T) => unknown): T {
  undos.push(() => undo(value))
  return value
}
test.afterEach(async ({}, testInfo) => {
  const registered = undos.splice(0).reverse()
  if (testInfo.status === 'passed' || testInfo.status === 'skipped') return
  for (const undo of registered) await (async () => undo())().catch(() => undefined)
})
