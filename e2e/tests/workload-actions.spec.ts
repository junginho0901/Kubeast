import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'

// The buttons of a Deployment, StatefulSet or DaemonSet — Restart, Scale, Set image — pressed through the drawer's
// header and a list row's menu on `self`, each held to what kubectl then reads and to its audit row. Objects are made in
// a namespace of this run only (e2e-wl-*), removed after. A Read user is refused each route naming resource.<kind>.edit
// and changes nothing; the Argo CD fixture (block mode in the dev values) shows no buttons and answers 409.

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PW = 'E2e-workload-actions-1!'
const STAMP = Date.now().toString(36)
const NS = `e2e-wl-${STAMP}`
const DEPLOY = `wl-web-${STAMP}`
const DAEMON = `wl-ds-${STAMP}`
const DRAWER = '[data-testid="resource-drawer"]'

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${kindName}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-wl-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}
const kubectl = kubectlFor('kubeast')
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

type Row = { TargetID: string; Namespace: string; Result: string; ActorEmail?: string; Before?: Record<string, unknown>; After?: Record<string, unknown>; CreatedAt: string }
async function rowsOf(request: APIRequestContext, admin: string, action: string, name: string, since: number): Promise<Row[]> {
  const res = await request.get(`/api/v1/auth/admin/audit-logs?action=${action}&limit=50`, { headers: bearer(admin) })
  expect(res.ok()).toBeTruthy()
  return ((await res.json()).items as Row[]).filter((r) => r.TargetID === name && r.Namespace === NS && Date.parse(r.CreatedAt) >= since - 5_000)
}

async function openDrawer(page: Page, list: string, name: string) {
  await page.goto(`/workloads/${list}?cluster=self&namespace=${NS}`)
  await page.getByRole('cell', { name, exact: true }).first().click()
  const drawer = page.locator(DRAWER).last()
  await expect(drawer.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 15000 })
  return drawer
}

test.describe('workload buttons', () => {
  let admin = ''
  let readerId = ''
  let reader = ''

  test.beforeAll(async ({ request }) => {
    test.skip(!PASSWORD, 'E2E_USER_PASSWORD not set')
    admin = await login(request, EMAIL, PASSWORD)
    kubectl(`create namespace ${NS}`)
    kubectl(`-n ${NS} create deployment ${DEPLOY} --image=registry.k8s.io/pause:3.10 --replicas=1`)
    kubectl(`-n ${NS} apply -f - <<'EOF'
apiVersion: apps/v1
kind: DaemonSet
metadata: {name: ${DAEMON}}
spec:
  selector: {matchLabels: {app: ${DAEMON}}}
  template:
    metadata: {labels: {app: ${DAEMON}}}
    spec: {containers: [{name: pause, image: registry.k8s.io/pause:3.10}]}
EOF`)
    const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
    const member = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
    const email = `e2e-wl-read-${STAMP}@kubeast.local`
    const res = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E workload buttons', email, password: PW, role_id: member.id } })
    expect(res.status(), `create ${email}`).toBe(201)
    readerId = (await res.json()).id
    expect((await request.put(`/api/v1/auth/admin/users/${readerId}/cluster-roles/self`, { headers: bearer(admin), data: { role: 'Read' } })).ok()).toBeTruthy()
    reader = await login(request, email, PW)
  })

  test.afterAll(async ({ request }) => {
    if (readerId) await request.delete(`/api/v1/auth/admin/users/${readerId}`, { headers: bearer(admin), failOnStatusCode: false })
    try {
      kubectl(`delete namespace ${NS} --ignore-not-found --wait=false`)
    } catch { /* the run skipped before making it */ }
  })

  test('Restart in the drawer sets restartedAt on the pod template, with its row', async ({ page, request }) => {
    const since = Date.now()
    const restartedAt = () => kubectl(`-n ${NS} get deployment ${DEPLOY} -o 'jsonpath={.spec.template.metadata.annotations.kubectl\\.kubernetes\\.io/restartedAt}'`)
    expect(restartedAt(), 'a new Deployment was never restarted').toBe('')
    const drawer = await openDrawer(page, 'deployments', DEPLOY)
    await drawer.getByTestId('workload-action-restart').click()
    const dialog = page.getByTestId('workload-action-dialog')
    await expect(dialog).toContainText(`${NS}/${DEPLOY}`)
    await expect(dialog).toContainText('kubectl.kubernetes.io/restartedAt')
    await dialog.getByTestId('workload-action-confirm').click()
    await expect(page.getByTestId('workload-action-done')).toContainText(DEPLOY, { timeout: 20000 })
    await page.waitForTimeout(6000)
    await expect(page.getByTestId('workload-action-done'), 'the line stays until it is closed').toContainText(DEPLOY)
    await page.getByTestId('workload-action-done').getByRole('button').click()
    await expect(page.getByTestId('workload-action-done')).toHaveCount(0)
    // the time is the server's: held to its row, not to this machine's clock
    const at = restartedAt()
    expect(Number.isNaN(Date.parse(at)), at).toBe(false)
    await expect.poll(async () => (await rowsOf(request, admin, 'k8s.deployment.restart', DEPLOY, since)).map((r) => [r.Result, r.After?.restarted_at]), { timeout: 10000 })
      .toEqual([['success', at]])
  })

  test('Scale from the row menu sets the replicas, with the count before and after in its row', async ({ page, request }) => {
    const since = Date.now()
    await page.goto(`/workloads/deployments?cluster=self&namespace=${NS}`)
    const row = page.getByRole('row').filter({ hasText: DEPLOY })
    await row.getByTestId('workload-row-menu').click()
    await page.getByTestId('workload-row-action-scale').click()
    const dialog = page.getByTestId('workload-action-dialog')
    await expect(dialog.getByTestId('workload-action-replicas-now')).toContainText('1')
    await dialog.getByTestId('workload-action-replicas').fill('2')
    await dialog.getByTestId('workload-action-confirm').click()
    await expect(page.getByTestId('workload-action-done')).toContainText('1 → 2', { timeout: 20000 })
    expect(kubectl(`-n ${NS} get deployment ${DEPLOY} -o jsonpath={.spec.replicas}`)).toBe('2')
    await expect(page.getByTestId('resource-drawer'), 'the menu does not open the row\'s drawer').toHaveCount(0)
    await expect.poll(async () => (await rowsOf(request, admin, 'k8s.deployment.scale', DEPLOY, since)).map((r) => [r.Result, r.Before?.replicas, r.After?.replicas]), { timeout: 10000 })
      .toEqual([['success', 1, 2]])
  })

  test('Scale of a Deployment an HPA targets names the HPA in the window; Cancel sends nothing', async ({ page }) => {
    const hpa = `${DEPLOY}-hpa`
    kubectl(`-n ${NS} autoscale deployment ${DEPLOY} --name=${hpa} --min=2 --max=2 --cpu-percent=80`)
    try {
      const writes: string[] = []
      page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/scale')) writes.push(r.url()) })
      const drawer = await openDrawer(page, 'deployments', DEPLOY)
      await drawer.getByTestId('workload-action-scale').click()
      const dialog = page.getByTestId('workload-action-dialog')
      await expect(dialog.getByTestId('workload-action-hpa')).toContainText(hpa, { timeout: 15000 })
      await dialog.getByTestId('workload-action-cancel').click()
      await expect(dialog).toHaveCount(0)
      expect(writes).toEqual([])
    } finally {
      kubectl(`-n ${NS} delete hpa ${hpa} --ignore-not-found`)
    }
  })

  test('Set image changes the container\'s image, with the image before and after in its row', async ({ page, request }) => {
    const since = Date.now()
    const drawer = await openDrawer(page, 'deployments', DEPLOY)
    await drawer.getByTestId('workload-action-image').click()
    const dialog = page.getByTestId('workload-action-dialog')
    await expect(dialog.getByTestId('workload-action-image-now')).toContainText('registry.k8s.io/pause:3.10')
    await expect(dialog.getByTestId('workload-action-confirm'), 'the same image sends nothing').toBeDisabled()
    await dialog.getByTestId('workload-action-image').fill('registry.k8s.io/pause:3.9')
    await dialog.getByTestId('workload-action-confirm').click()
    await expect(page.getByTestId('workload-action-done')).toContainText('registry.k8s.io/pause:3.9', { timeout: 20000 })
    expect(kubectl(`-n ${NS} get deployment ${DEPLOY} -o jsonpath={.spec.template.spec.containers[0].image}`)).toBe('registry.k8s.io/pause:3.9')
    await expect.poll(async () => (await rowsOf(request, admin, 'k8s.deployment.set_image', DEPLOY, since)).map((r) => [r.Result, r.Before?.image, r.After?.image]), { timeout: 10000 })
      .toEqual([['success', 'registry.k8s.io/pause:3.10', 'registry.k8s.io/pause:3.9']])
  })

  test('a DaemonSet has Restart and Set image but no Scale, in its row menu and its drawer', async ({ page, request }) => {
    await page.goto(`/workloads/daemonsets?cluster=self&namespace=${NS}`)
    const menuButton = page.getByRole('row').filter({ hasText: DAEMON }).getByTestId('workload-row-menu')
    await menuButton.click()
    await expect(page.getByRole('menuitem')).toHaveText([/^(Restart|재시작)$/, /^(Set image|이미지 바꾸기)$/])
    await expect(page.getByRole('menuitem').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu'), 'Escape closes the row menu').toHaveCount(0)
    await expect(menuButton, 'and gives the focus back to its button').toBeFocused()
    await expect(menuButton).toHaveAttribute('aria-expanded', 'false')
    const drawer = await openDrawer(page, 'daemonsets', DAEMON)
    await expect(drawer.getByTestId('workload-action-scale')).toHaveCount(0)
    await expect(drawer.getByTestId('workload-action-restart')).toHaveCount(1)
    const scale = await request.patch(`/api/v1/cluster/namespaces/${NS}/daemonsets/${DAEMON}/scale?cluster=self`, { headers: bearer(admin), data: { replicas: 2 }, failOnStatusCode: false })
    expect([404, 405]).toContain(scale.status())
  })

  test('a Read user is refused each route naming the kind\'s edit permission, and nothing changes', async ({ request }) => {
    const before = kubectl(`-n ${NS} get deployment ${DEPLOY} -o jsonpath={.spec.replicas},{.spec.template.spec.containers[0].image},{.metadata.generation}`)
    for (const [method, route, data] of [
      ['POST', 'restart', undefined],
      ['PATCH', 'scale', { replicas: 3 }],
      ['PATCH', 'image', { container: 'pause', image: 'registry.k8s.io/pause:3.8' }],
    ] as const) {
      const res = await request.fetch(`/api/v1/cluster/namespaces/${NS}/deployments/${DEPLOY}/${route}?cluster=self`, { method, headers: bearer(reader), data, failOnStatusCode: false })
      expect(res.status(), route).toBe(403)
      expect(await res.text(), route).toContain('resource.deployment.edit')
    }
    expect(kubectl(`-n ${NS} get deployment ${DEPLOY} -o jsonpath={.spec.replicas},{.spec.template.spec.containers[0].image},{.metadata.generation}`)).toBe(before)
  })

  test('a workload Argo CD manages in block mode: no buttons in its drawer, and the routes answer 409', async ({ page, request }) => {
    const features = await (await request.get('/api/v1/cluster/features?cluster=self', { headers: bearer(admin) })).json()
    test.skip(features.gitops?.argocd?.enabled !== true || features.gitops.argocd.mode !== 'block', 'gitops.argocd is not in block mode on this install')
    const managed = await request.get('/api/v1/cluster/namespaces/default/deployments/e2e-argo-managed/describe?cluster=self', { headers: bearer(admin), failOnStatusCode: false })
    test.skip(managed.status() === 404, 'fixture e2e-argo-managed is missing (deploy/kind/fixtures.yaml)')
    const restart = await request.post('/api/v1/cluster/namespaces/default/deployments/e2e-argo-managed/restart?cluster=self', { headers: bearer(admin), failOnStatusCode: false })
    expect(restart.status(), await restart.text()).toBe(409)
    await page.goto('/workloads/deployments?cluster=self')
    await page.getByPlaceholder(/search/i).first().fill('e2e-argo-managed')
    await page.getByRole('cell', { name: 'e2e-argo-managed', exact: true }).first().click()
    const drawer = page.locator(DRAWER).last()
    await expect(drawer.getByTestId('argo-badge')).toContainText('e2e-app', { timeout: 15000 })
    await expect(drawer.getByTestId(/^workload-action-(restart|scale|image)$/)).toHaveCount(0)
  })
})
