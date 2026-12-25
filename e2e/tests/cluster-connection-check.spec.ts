import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { ACT, ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, bearer, dropPerson, login, makePerson, type Person } from './dashboards-crud-support'
import { runKind } from './kind-names'

// Admin > Clusters > Check: the window opens from the cluster's row and shows the rows read from the cluster; the route
// answers an admin who registers or edits clusters and refuses a Read user; a second ask within 30 seconds is the server's
// kept answer; a Read-proxy Role that lost its grant shows as missing with a piece to apply that keeps the other names, and
// the piece applied makes the row ok; a log label that the store does not have shows as a warning with the names it has.
// It runs on the cluster the project's stored session reaches (E2E_DASHBOARDS_CLUSTER), whose Prometheus is named by the
// chart's viewerProxyServices and whose log store is the target stack's Loki. kubectl goes to that cluster's kind
// kubeconfig, helm to the repo-local kind kubeconfig or KUBECONFIG, never the shell's default; every change is put back at the end, by the test or its cleanup.

const URL = `/api/v1/cluster/connection-check?cluster=${encodeURIComponent(CLUSTER)}`
const ROLE = 'kubeast:viewer-proxy'
const OTHER_SERVICE = 'e2e-other:1234'

const LOCAL_KUBECONFIG = path.resolve(__dirname, '../../.kubeconfig-kind')
const KUBECONFIG = process.env.KUBECONFIG || (fs.existsSync(LOCAL_KUBECONFIG) ? LOCAL_KUBECONFIG : '')
// the Role is read and changed on the cluster the check looks at: its kind cluster's own kubeconfig (E2E_CLUSTER_KIND, else kubeast for self and kubeast-b for the others)
let clusterKubeconfig = ''
const clusterKubeconfigPath = () => {
  if (clusterKubeconfig) return clusterKubeconfig
  const kind = process.env.E2E_CLUSTER_KIND || (CLUSTER === 'self' ? process.env.KIND_CLUSTER_NAME || 'kubeast' : 'kubeast-b')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-check-'))
  clusterKubeconfig = path.join(dir, 'kubeconfig')
  fs.writeFileSync(clusterKubeconfig, execFileSync('kind', ['get', 'kubeconfig', '--name', runKind(kind)], { encoding: 'utf8' }), { mode: 0o600 })
  return clusterKubeconfig
}
const kubectl = (args: string[], input?: string) => {
  return execFileSync('kubectl', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, KUBECONFIG: clusterKubeconfigPath() } })
}

const HELM_RELEASE = process.env.E2E_HELM_RELEASE || 'kubeast'
const HELM_NAMESPACE = process.env.E2E_HELM_NAMESPACE || 'kubeast'
const CHART = path.resolve(__dirname, '../../helm/kubeast')
const helm = (args: string[]) => {
  if (!KUBECONFIG) throw new Error('KUBECONFIG is unset and .kubeconfig-kind is missing: refusing to run helm against the default kubeconfig')
  return execFileSync('helm', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, KUBECONFIG } })
}

type Row = { id: string; state: string; detail: string; verify?: string; fix?: { kind: string; text: string; doc?: string; doc_ko?: string } }
type Answer = { cached: boolean; fresh_until: string; sections: { id: string; rows: Row[] }[] }
const rowOf = (a: Answer, id: string): Row => {
  const found = a.sections.flatMap((s) => s.rows).find((r) => r.id === id)
  expect(found, `row ${id}`).toBeTruthy()
  return found as Row
}

// the server keeps an answer for 30 seconds (connection_check.go) and says until when (fresh_until): wait for that time, then ask until one is new
async function askFresh(request: APIRequestContext, token: string): Promise<Answer> {
  const ask = async () => {
    const res = await request.get(URL, { headers: bearer(token) })
    expect(res.status(), await res.text()).toBe(200)
    return (await res.json()) as Answer
  }
  let body = await ask()
  if (!body.cached) return body
  const until = Date.parse(body.fresh_until)
  expect(Number.isNaN(until), `fresh_until ${body.fresh_until}`).toBe(false)
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, until - Date.now()) + 1_000))
  await expect.poll(async () => { body = await ask(); return body.cached }, { timeout: 25_000, intervals: [1_000, 3_000, 5_000] }).toBe(false) // a new check takes up to 20 s (connectionCheckDeadline)
  return body
}

const withoutServerFields = (role: Record<string, any>) => {
  const { resourceVersion, uid, creationTimestamp, managedFields, generation, ...metadata } = role.metadata
  void resourceVersion; void uid; void creationTimestamp; void managedFields; void generation
  return { ...role, metadata }
}

test.describe.configure({ mode: 'serial' })

test.describe('admin clusters: the Connection check window', () => {
  let admin = ''
  let reader: Person | undefined
  let savedRole: Record<string, any> | null = null
  let roleNamespace = ''
  let savedPodLabel: string | null = null

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    reader = await makePerson(request, admin, 'check-read', 'Read')
  })

  test.afterAll(async ({ request }) => {
    // the hook takes the project's 30 s unless told: `helm upgrade --wait` below waits up to 180 s
    test.setTimeout(240_000)
    await dropPerson(request, admin, reader)
    if (savedRole && roleNamespace) kubectl(['apply', '-f', '-'], JSON.stringify(withoutServerFields(savedRole)))
    if (savedPodLabel !== null) helm(['upgrade', HELM_RELEASE, CHART, '-n', HELM_NAMESPACE, '--reset-then-reuse-values', '--set', `features.logSearch.labels.pod=${savedPodLabel}`, '--wait', '--timeout', '180s'])
  })

  test('opens from the row and shows the connection and RBAC rows as read from the cluster', async ({ page }) => {
    // opening the window asks for a new check (up to 20 s) after the page loads
    test.setTimeout(60_000)
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`check-cluster-${CLUSTER}`).click(ACT)
    const window = page.getByTestId('cluster-check')
    await expect(window).toBeVisible(ACT)
    await expect(window.getByRole('heading', { name: 'Connection check' })).toBeVisible(ACT)
    for (const id of ['api_server', 'kube_system_uid', 'credential_identity', 'viewer_reads', 'viewer_no_secrets', 'operator_writes', 'admin_all', 'cache_rbac_watch']) {
      await expect(window.getByTestId(`check-row-${id}`), id).toHaveAttribute('data-state', 'ok', ACT)
    }
    await expect(window.getByTestId('cluster-check-summary')).toBeVisible(ACT)
  })

  test('answers an admin with every section and refuses a Read user', async ({ request }) => {
    const ok = await request.get(URL, { headers: bearer(admin) })
    expect(ok.status(), await ok.text()).toBe(200)
    const body = await ok.json()
    expect(body.sections.map((s: { id: string }) => s.id)).toEqual(['connection', 'rbac', 'stores', 'switches'])
    expect(body.fresh_until).toBeTruthy()

    const refused = await request.get(URL, { headers: bearer(reader!.token) })
    expect(refused.status()).toBe(403)
    expect(await refused.text()).toContain('admin.clusters.create or admin.clusters.update')
  })

  test('answers a second ask within 30 seconds from the kept answer', async ({ request }) => {
    // one askFresh waits to fresh_until (30 s) and a new check (up to 20 s + 5 s)
    test.setTimeout(75_000)
    const first = await askFresh(request, admin)
    const second = await request.get(URL, { headers: bearer(admin) })
    expect(second.status()).toBe(200)
    const body = await second.json()
    expect(body.cached).toBe(true)
    expect(body.fresh_until).toBe(first.fresh_until)
  })

  test('a Read-proxy Role that lost its grant is missing with a piece that keeps the other names, and the piece makes it ok', async ({ page, request }) => {
    // three askFresh (each up to ~56 s) and the window in between
    test.setTimeout(180_000)
    const before = await askFresh(request, admin)
    const proxy = rowOf(before, 'viewer_proxy_prometheus')
    expect(proxy.state, proxy.detail).toBe('ok')
    roleNamespace = /may get ([^/\s]+)\//.exec(proxy.detail)?.[1] ?? ''
    expect(roleNamespace, proxy.detail).not.toBe('')
    savedRole = JSON.parse(kubectl(['get', 'role', ROLE, '-n', roleNamespace, '-o', 'json']))
    const names: string[] = (savedRole!.rules as { resourceNames?: string[] }[]).flatMap((r) => r.resourceNames ?? [])
    expect(names.length).toBeGreaterThan(0)

    // the Role keeps one name that is not Prometheus's
    kubectl(['patch', 'role', ROLE, '-n', roleNamespace, '--type=json', '-p', JSON.stringify([{ op: 'replace', path: '/rules/0/resourceNames', value: [OTHER_SERVICE] }])])
    const missing = await askFresh(request, admin)
    const row = rowOf(missing, 'viewer_proxy_prometheus')
    expect(row.state, row.detail).toBe('missing')
    expect(row.fix?.kind).toBe('yaml')
    expect(row.fix?.text).toContain(OTHER_SERVICE)
    for (const n of names) expect(row.fix?.text, n).toContain(n)
    expect(row.verify).toContain('--subresource=proxy')

    // the window shows it, the command can be copied, and the page of the fix is linked
    await page.goto('/admin/clusters', ACT)
    await page.getByTestId(`check-cluster-${CLUSTER}`).click(ACT)
    const window = page.getByTestId('cluster-check')
    await expect(window.getByTestId('check-row-viewer_proxy_prometheus')).toHaveAttribute('data-state', 'missing', ACT)
    const verifies = window.locator('[data-testid^="check-verify-"]:not([data-testid$="-copy"])')
    expect(await verifies.count()).toBeGreaterThan(0)
    const copy = window.getByTestId('check-verify-viewer_proxy_prometheus-copy')
    await expect(copy).toBeVisible(ACT)
    await copy.click(ACT)
    await expect(copy).toHaveText(/Copied/, ACT)
    await expect(window.getByTestId('check-fix-doc-viewer_proxy_prometheus')).toHaveAttribute('href', /docs\/.*cluster-requirements\.md#/, ACT)

    // the piece applied, and Run again after the answer stops standing, make the row ok with the other name still there
    kubectl(['apply', '-f', '-'], row.fix!.text)
    const after = await askFresh(request, admin)
    expect(rowOf(after, 'viewer_proxy_prometheus').state).toBe('ok')
    const applied = JSON.parse(kubectl(['get', 'role', ROLE, '-n', roleNamespace, '-o', 'json']))
    const kept: string[] = (applied.rules as { resourceNames?: string[] }[]).flatMap((r) => r.resourceNames ?? [])
    expect(kept).toContain(OTHER_SERVICE)
    for (const n of names) expect(kept, n).toContain(n)

    // put the Role back as it was
    kubectl(['apply', '-f', '-'], JSON.stringify(withoutServerFields(savedRole!)))
    savedRole = null
  })

  test('a log label the store does not have is a warning that names the labels it has and a values piece', async ({ request }) => {
    // two `helm upgrade --wait --timeout 180s`, two polls of up to 60 s, one askFresh (~56 s), margin
    test.setTimeout(600_000)
    const values = JSON.parse(helm(['get', 'values', HELM_RELEASE, '-n', HELM_NAMESPACE, '--all', '-o', 'json']))
    const podLabel: string = values?.features?.logSearch?.labels?.pod ?? ''
    expect(podLabel, 'features.logSearch.labels.pod of the release').not.toBe('')
    savedPodLabel = podLabel

    helm(['upgrade', HELM_RELEASE, CHART, '-n', HELM_NAMESPACE, '--reset-then-reuse-values', '--set', 'features.logSearch.labels.pod=e2e_no_such_label', '--wait', '--timeout', '180s'])
    await expect.poll(async () => {
      const res = await request.get(URL, { headers: bearer(admin) })
      if (res.status() !== 200) return `status ${res.status()}`
      const row = rowOf(await res.json(), 'log_labels')
      return row.state
    }, { timeout: 60_000, intervals: [5_000] }).toBe('warn')

    const answer = await askFresh(request, admin)
    const row = rowOf(answer, 'log_labels')
    expect(row.detail).toContain('e2e_no_such_label')
    // the names the store has: the bundle that fits is named and its names are in the piece to add
    expect(row.detail).toContain('names fit')
    expect(row.fix?.kind).toBe('values')
    expect(row.fix?.text).toContain('logSearch')
    expect(row.fix?.text).toContain('container:')

    // put the label back and see the row go ok again
    helm(['upgrade', HELM_RELEASE, CHART, '-n', HELM_NAMESPACE, '--reset-then-reuse-values', '--set', `features.logSearch.labels.pod=${podLabel}`, '--wait', '--timeout', '180s'])
    savedPodLabel = null
    await expect.poll(async () => {
      const res = await request.get(URL, { headers: bearer(admin) })
      if (res.status() !== 200) return `status ${res.status()}`
      return rowOf(await res.json(), 'log_labels').state
    }, { timeout: 60_000, intervals: [5_000] }).toBe('ok')
  })
})
