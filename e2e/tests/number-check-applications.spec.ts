import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect } from '@playwright/test'
import { runKind } from './kind-names'
import { sessionToken } from './session-token'

// The Applications screen's numbers are the cluster's, in a namespace of its own: one Deployment marked by Argo CD's
// tracking annotation, one by Helm's annotations, one by the app.kubernetes.io/ labels and one unmarked, with no Argo CD
// and no Helm release in the cluster. The rows, their counts and the "No application" line are compared with kubectl;
// an application's screen opens its object's window, survives a reload and leads to the graph grouped by application.

const SCREEN = { path: '/applications' }
const NS = 'e2e-apps-num'

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-number-apps-'))
  const kcPath = path.join(dir, 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return {
    run: (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(),
    apply: (yaml: string) => {
      const file = path.join(dir, 'fixtures.yaml')
      fs.writeFileSync(file, yaml)
      execSync(`kubectl --kubeconfig ${kcPath} apply -f ${file}`, { stdio: 'pipe' })
    },
  }
}
const k = kubectlFor('kubeast')

const deployment = (name: string, replicas: number, meta = '') => `
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${name}
  namespace: ${NS}${meta}
spec:
  replicas: ${replicas}
  selector: { matchLabels: { app: ${name} } }
  template:
    metadata: { labels: { app: ${name} } }
    spec:
      automountServiceAccountToken: false
      containers: [{ name: app, image: registry.k8s.io/pause:3.10 }]
`

const APPS = [
  { app: 'e2e-shop', deployment: 'argo-web', replicas: 1, source: 'Argo CD', meta: `\n  annotations: { argocd.argoproj.io/tracking-id: "e2e-shop:apps/Deployment:${NS}/argo-web" }` },
  { app: 'e2e-release', deployment: 'helm-web', replicas: 2, source: 'Helm', meta: `\n  annotations: { meta.helm.sh/release-name: e2e-release, meta.helm.sh/release-namespace: ${NS} }` },
  { app: 'e2e-parts', deployment: 'parts-web', replicas: 3, source: 'app.kubernetes.io/part-of', meta: '\n  labels: { app.kubernetes.io/part-of: e2e-parts }' },
]
const FIXTURES = `
apiVersion: v1
kind: Namespace
metadata: { name: ${NS} }
${APPS.map((a) => deployment(a.deployment, a.replicas, a.meta)).join('')}${deployment('plain-web', 1)}
---
apiVersion: v1
kind: Service
metadata:
  name: helm-svc
  namespace: ${NS}
  annotations: { meta.helm.sh/release-name: e2e-release, meta.helm.sh/release-namespace: ${NS} }
spec:
  selector: { app: helm-web }
  ports: [{ port: 80 }]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: ${NS}-helm-role
  annotations: { meta.helm.sh/release-name: e2e-release, meta.helm.sh/release-namespace: ${NS} }
rules: []
`

test.describe('Applications — numbers against the cluster', () => {
  test.beforeAll(() => {
    test.setTimeout(180_000)
    k.apply(FIXTURES)
    for (const name of [...APPS.map((a) => a.deployment), 'plain-web']) k.run(`-n ${NS} rollout status deployment/${name} --timeout=120s`)
  })

  test.afterAll(() => {
    test.setTimeout(150_000)
    // waited out: the specs after this one count the cluster's workloads
    k.run(`delete namespace ${NS} --ignore-not-found --wait=true --timeout=120s`)
    k.run(`delete clusterrole ${NS}-helm-role --ignore-not-found`)
  })

  test('rows, counts and the line for what has no application; an application opens and keeps after a reload', async ({ page }) => {
    await page.goto(`${SCREEN.path}?cluster=self&namespace=${NS}`)
    const rows = page.getByTestId('application-row')
    await expect(rows).toHaveCount(APPS.length, { timeout: 30000 })
    await expect(page.getByTestId('stat-card-total')).toContainText(String(APPS.length))
    for (const a of APPS) {
      const ready = k.run(`-n ${NS} get deployment ${a.deployment} -o jsonpath={.status.readyReplicas}`)
      const row = rows.filter({ hasText: a.app })
      await expect(row).toContainText(a.source)
      await expect(row).toContainText(`${ready}/${a.replicas}`)
      await expect(row.getByTestId('application-status')).toHaveAttribute('data-status', 'healthy')
    }
    // the unmarked Deployment and its Pod
    await expect(page.getByTestId('applications-none')).toContainText('No application (objects: 2)')

    await rows.filter({ hasText: 'e2e-release' }).click()
    const object = page.locator('[data-testid="application-object"][data-kind="Deployment"]')
    await expect(object).toHaveAttribute('data-name', 'helm-web', { timeout: 30000 })
    await expect(page.locator('[data-testid="application-object"][data-kind="Pod"]')).toHaveCount(2)
    await page.reload()
    await expect(page.getByTestId('application-view')).toContainText('e2e-release', { timeout: 30000 })
    await object.click()
    await expect(page).toHaveURL(/detail=Deployment/)
    await page.keyboard.press('Escape')
    await page.getByTestId('application-graph-link').click()
    await expect(page).toHaveURL(/\/cluster\/resource-graph\?.*group=app/)
  })

  test('a list filtered to one application has that application\'s objects, and asks nothing without a filter', async ({ page }) => {
    const asked: string[] = []
    page.on('request', (r) => { if (r.url().includes('/applications/members')) asked.push(r.url()) })
    await page.goto(`/workloads/deployments?cluster=self&namespace=${NS}`)
    await expect(page.getByTestId('deployments-stat-cards')).toContainText(String(APPS.length + 1), { timeout: 30000 })
    expect(asked).toEqual([])

    await page.getByTestId('app-picker').click()
    await page.getByTestId('app-picker-option').filter({ hasText: 'e2e-release' }).click()
    await expect(page).toHaveURL(/[?&]app=/)
    await expect(page.getByTestId('deployments-stat-cards').getByTestId('stat-card-total')).toContainText('1')
    await expect(page.getByRole('cell', { name: 'helm-web', exact: true })).toBeVisible()
    await expect(page.getByRole('cell', { name: 'argo-web', exact: true })).toHaveCount(0)

    await page.goto(`/workloads/deployments?cluster=self&namespace=${NS}&app=(none)`)
    await expect(page.getByRole('cell', { name: 'plain-web', exact: true })).toBeVisible({ timeout: 30000 })
    await expect(page.getByRole('cell', { name: 'helm-web', exact: true })).toHaveCount(0)

    // the application's page leads to its Pods
    await page.goto(`${SCREEN.path}?cluster=self&namespace=${NS}`)
    await page.getByTestId('application-row').filter({ hasText: 'e2e-release' }).click()
    await page.getByTestId('application-pods-link').click()
    await expect(page).toHaveURL(/\/workloads\/pods\?.*app=/)
    await expect(page.getByTestId('pods-stat-cards').getByTestId('stat-card-total')).toContainText('2', { timeout: 30000 })

    // and to its other lists
    await page.goto(`${SCREEN.path}?cluster=self&namespace=${NS}`)
    await page.getByTestId('application-row').filter({ hasText: 'e2e-release' }).click()
    await page.getByTestId('application-list-link-Service').click()
    await expect(page).toHaveURL(/\/network\/services\?.*app=/)
    await expect(page.getByRole('cell', { name: 'helm-svc', exact: true })).toBeVisible({ timeout: 30000 })
    await page.goto(`/network/services?cluster=self&namespace=${NS}&app=(none)`)
    await expect(page.getByRole('cell', { name: 'helm-svc', exact: true })).toHaveCount(0)

    // a cluster's kind, whose rows have no namespace
    await page.goto(`/security/clusterroles?cluster=self&app=${encodeURIComponent(`${NS}/e2e-release`)}`)
    await expect(page.getByRole('cell', { name: `${NS}-helm-role`, exact: true })).toBeVisible({ timeout: 30000 })
    await expect(page.getByRole('cell', { name: 'cluster-admin', exact: true })).toHaveCount(0)
  })

  test('the application choice stands in the search row, beside the search box from 1280 and under it below', async ({ page }) => {
    const boxes = async () => {
      const row = page.getByTestId('list-filter-row')
      return { search: (await row.locator('.search-field').boundingBox())!, app: (await row.getByTestId('app-picker').boundingBox())! }
    }
    // the row's columns start at the app's lg width, 80rem
    for (const width of [1600, 1280, 1279, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`/workloads/deployments?cluster=self&namespace=${NS}`)
      await expect(page.getByTestId('app-picker')).toBeVisible({ timeout: 30000 })
      const { search, app } = await boxes()
      if (width < 1280) {
        expect(app.y).toBeGreaterThan(search.y + search.height)
        expect(Math.abs(app.x - search.x)).toBeLessThan(2)
        expect(Math.abs(app.width - search.width)).toBeLessThan(2)
      } else {
        expect(Math.abs(app.y - search.y)).toBeLessThan(2)
        expect(app.x).toBeGreaterThan(search.x + search.width)
        expect(search.width).toBeGreaterThan(app.width * 1.9)
      }
      await page.getByTestId('app-picker').click()
      const list = page.getByTestId('list-filter-row').getByRole('group', { name: 'Application' })
      // the list opens scaled down and grows into place: its box is measured after that
      await list.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      const panel = (await list.boundingBox())!
      const field = (await page.getByTestId('app-picker').boundingBox())!
      expect(Math.abs(panel.x - field.x)).toBeLessThan(2)
      expect(Math.abs(panel.width - field.width)).toBeLessThan(2)

      // a cluster's list has the choice at the same place and width
      await page.goto('/security/clusterroles?cluster=self')
      await expect(page.getByTestId('app-picker')).toBeVisible({ timeout: 30000 })
      const cluster = (await boxes()).app
      expect(Math.abs(cluster.x - app.x)).toBeLessThan(2)
      expect(Math.abs(cluster.width - app.width)).toBeLessThan(2)
    }
  })

  test('an application opened by a Read user says that its Secrets were not read', async ({ browser, request }) => {
    const signIn = await request.post('/api/v1/auth/login', { data: { email: process.env.E2E_USER_EMAIL || 'admin', password: process.env.E2E_USER_PASSWORD || '' } })
    expect(signIn.ok(), `admin login: ${signIn.status()}`).toBeTruthy()
    const admin = { Authorization: `Bearer ${sessionToken(signIn)}`, 'X-Requested-With': 'XMLHttpRequest' }
    const id = Date.now().toString(36)
    const email = `e2e-apps-read-${id}@kubeast.local`
    const password = `apps-${id}-pw`
    const created = await request.post('/api/v1/auth/admin/users', { headers: admin, data: { name: `E2E applications read ${id}`, email, password } })
    expect(created.status(), await created.text()).toBe(201)
    const userId = (await created.json()).id as string
    const ctx = await browser.newContext({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:30080', storageState: { cookies: [], origins: [] }, locale: 'en-US' })
    try {
      const grant = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/self`, { headers: admin, data: { role: 'Read' } })
      expect(grant.ok(), await grant.text()).toBeTruthy()
      const page = await ctx.newPage()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').first().fill(email)
      await page.locator('input[type="password"]').first().fill(password)
      await page.locator('button[type="submit"]').first().click()
      await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20_000 })
      const who = await ctx.request.get('/api/v1/cluster/namespaces?cluster=self')
      const access = JSON.parse(Buffer.from(who.headers()['x-kubeast-access'] ?? '', 'base64url').toString('utf8')) as { impersonation?: boolean }
      test.skip(access.impersonation !== true, 'impersonation is off: Kubeast reads as its own service account')

      await page.goto(`${SCREEN.path}?cluster=self&namespace=${NS}`)
      await page.getByTestId('application-row').filter({ hasText: 'e2e-shop' }).click({ timeout: 30000 })
      const lines = page.getByTestId('application-notice').locator('p')
      const notRead = lines.filter({ hasText: /was not read/ })
      await expect(notRead).toHaveCount(1, { timeout: 30000 })
      await expect(notRead).toHaveText(/^Secret was not read/)
      await expect(notRead).toBeVisible()
    } finally {
      await ctx.close()
      await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: admin })
    }
  })
})
