import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext, type Page } from '@playwright/test'

import { sessionToken } from './session-token'
import { runKind } from './kind-names'
// the address the screen calls
import { POD_MAP_PATH } from '../../frontend/src/services/api/podMapPath'

// Infra Map: what a browser without a fast 3D is told, what the list says of a problem and of a name with markup, the
// reads (on entry and Refresh only) and a map past its limit. The answers are stood in, so no cluster object is made.

const POD_MAP = {
  nodes: ['n1'], namespaces: ['e2e-map'], owners: [], labels: [{ app: 'web' }], reasons: ['Running', 'CrashLoopBackOff'],
  pods: [['web-ok', 0, 0, -1, 0, 0, 0, 0], ['<img src=x onerror=alert(1)>', 0, 0, -1, 0, 2, 1, 7]],
  read_namespaces: null, total: 2, limit: 3000, over: false, revision: 'e2e', source: 'index',
}
const SERVICE = { name: 'web', namespace: 'e2e-map', type: 'ClusterIP', ports: [], selector: { app: 'web' }, created_at: '2026-01-01T00:00:00Z' }
const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PW = 'E2e-map-throwaway-1!'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

// A grant limited to namespaces acts as kubeast:role:read: the cluster lets k8s-service act as that group and binds it
// to view in kube-system for the test, as pods-server-page.spec.ts does.
const RBAC = 'e2e-map-read'
function scopedRead(): () => void {
  const kubeconfig = path.join(fs.mkdtempSync(path.join(os.tmpdir(), `${RBAC}-`)), 'kubeconfig')
  fs.writeFileSync(kubeconfig, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
  const kubectl = (args: string) => execSync(`kubectl --kubeconfig ${kubeconfig} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
  const undo = () => {
    for (const what of [`-n kube-system delete rolebinding ${RBAC}`, `delete clusterrolebinding ${RBAC}`, `delete clusterrole ${RBAC}`]) kubectl(`${what} --ignore-not-found`)
  }
  undo()
  kubectl(`create clusterrole ${RBAC} --verb=impersonate --resource=groups --resource-name=kubeast:role:read`)
  kubectl(`create clusterrolebinding ${RBAC} --clusterrole=${RBAC} --serviceaccount=kubeast:k8s-service`)
  kubectl(`-n kube-system create rolebinding ${RBAC} --clusterrole=view --group=kubeast:role:read`)
  return undo
}

// an account is deleted after the test as well: a test that times out has its request context ended before its finally
const madeUsers: { id: string; headers: Record<string, string> }[] = []
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeUsers.splice(0)) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers, failOnStatusCode: false })
})

// a user whose grant on self is Read, limited to kube-system
async function limitedUser(request: APIRequestContext, admin: string): Promise<{ id: string; email: string }> {
  const email = `e2e-map-${Date.now().toString(36)}@kubeast.local`
  const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const member = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
  const made = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E infra map', email, password: PW, role_id: member.id } })
  expect(made.status(), `create ${email}`).toBe(201)
  const id = String((await made.json()).id)
  madeUsers.push({ id, headers: bearer(admin) })
  const granted = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/self`, { headers: bearer(admin), data: { role: 'Read', namespaces: ['kube-system'] } })
  expect(granted.ok(), `grant ${email}: ${granted.status()}`).toBeTruthy()
  return { id, email }
}

async function loginUI(page: Page, email: string, password: string) {
  await page.context().clearCookies()
  await page.goto('/login')
  await page.locator('input[autocomplete="email"]').first().fill(email)
  await page.locator('input[type="password"]').first().fill(password)
  await page.locator('button[type="submit"]').first().click()
  await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20_000 })
}

const READS = new RegExp(`/api/v1(${POD_MAP_PATH}|/cluster/(nodes|services/all|ingresses/all|httproutes/all))(\\?|$)`)

async function standIn(page: Page, pods: object = POD_MAP) {
  await page.addInitScript(() => { try { localStorage.setItem('i18nextLng', 'en') } catch { /* private mode */ } })
  await page.route(`**/api/v1${POD_MAP_PATH}**`, (route) => route.fulfill({ json: pods }))
  await page.route(/\/api\/v1\/cluster\/nodes(\?|$)/, (route) => route.fulfill({ json: [{ name: 'n1', status: 'Ready', labels: {} }] }))
  await page.route('**/api/v1/cluster/services/all**', (route) => route.fulfill({ json: [SERVICE, { ...SERVICE, name: 'headless-none', selector: null }] }))
  await page.route('**/api/v1/cluster/ingresses/all**', (route) => route.fulfill({ json: [] }))
  await page.route('**/api/v1/cluster/httproutes/all**', (route) => route.fulfill({ json: [] }))
}

// The browser refuses a context that would be slow; `never` refuses every one.
const slowGraphics = (page: Page, never: boolean) =>
  page.addInitScript((all) => {
    const real = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attributes?: WebGLContextAttributes) {
      if (type.startsWith('webgl') && (all || attributes?.failIfMajorPerformanceCaveat)) return null
      return real.call(this, type, attributes)
    } as typeof real
  }, never)

test.describe('Infra Map', () => {
  test('asks before drawing without a graphics chip, and draws when asked', async ({ page }) => {
    await standIn(page)
    await slowGraphics(page, false)
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByText('would draw 3D without a graphics chip')).toBeVisible()
    await expect(page.getByTestId('infra-map-canvas')).toHaveCount(0)
    await page.getByRole('button', { name: 'Open 3D anyway' }).click()
    await expect(page.getByTestId('infra-map-canvas')).toBeVisible()
  })

  test('selects the box pressed on the drawing', async ({ page }) => {
    await standIn(page)
    await page.goto('/infra-map?cluster=self')
    const canvas = page.getByTestId('infra-map-canvas')
    const anyway = page.getByRole('button', { name: 'Open 3D anyway' })
    await expect(canvas.or(anyway)).toBeVisible()
    if (await anyway.isVisible()) await anyway.click()
    await page.getByRole('button', { name: 'Services', exact: true }).click()
    await page.getByRole('button', { name: 'Ingresses, HTTPRoutes', exact: true }).click()
    // a name stands beside its box and says where the box is: the point it is of is in data-x and data-y
    const name = canvas.locator('xpath=../../div[@aria-hidden="true"]/div').filter({ hasText: 'onerror' })
    await expect(name).toBeVisible()
    const before = JSON.stringify(await name.boundingBox())
    await page.getByRole('button', { name: 'Top', exact: true }).click()
    // the name moves with the next drawing: press only once it has left the 3D place and stands still
    let last = before
    await expect.poll(async () => {
      const now = JSON.stringify(await name.boundingBox())
      const still = now !== before && now === last
      last = now
      return still
    }, { intervals: [500], timeout: 20_000 }).toBe(true)
    const on = { x: Number(await name.getAttribute('data-x')), y: Number(await name.getAttribute('data-y')) }
    await expect(canvas).toHaveAttribute('aria-describedby', /.+/)
    // just under the top of the box, which is the point the name is of
    await canvas.click({ position: { x: on.x, y: on.y + 2 } })
    await expect(page.getByTestId('infra-map-selected')).toContainText('CrashLoopBackOff')
  })

  test('has the list without any 3D, a problem in it opening its card, and markup in a name shown as text', async ({ page }) => {
    let dialogs = 0
    page.on('dialog', async (d) => { dialogs++; await d.dismiss() })
    await standIn(page)
    await slowGraphics(page, true)
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByText('This browser cannot draw 3D')).toBeVisible()
    const problems = page.getByTestId('infra-map-problems')
    await problems.getByRole('button', { name: /<img src=x onerror=alert\(1\)>/ }).click()
    await expect(page.getByTestId('infra-map-selected')).toContainText('CrashLoopBackOff')
    await expect(page.getByTestId('infra-map-selected')).toContainText('7 restarts')
    await expect(page).toHaveURL(/[?&]selected=Pod/)
    // a Service with no selector is no problem: its own list has it
    await page.getByTestId('infra-map-list-services').click()
    await page.getByRole('button', { name: /headless-none/ }).click()
    await expect(page.getByTestId('infra-map-selected')).toContainText('It has no selector')
    expect(dialogs).toBe(0)
  })

  test('reads on entry and on Refresh only', async ({ page }) => {
    test.setTimeout(120_000)
    await standIn(page)
    let reads = 0
    page.on('request', (r) => { if (READS.test(r.url())) reads++ })
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByTestId('infra-map-namespaces')).toBeVisible()
    await expect.poll(() => reads).toBeGreaterThanOrEqual(5)
    const entry = reads
    await page.waitForTimeout(60_000)
    expect(reads).toBe(entry)
    await page.getByTestId('infra-map-refresh').click()
    await expect.poll(() => reads).toBe(entry + 5)
  })

  test('says what is over the limit and reads nothing more', async ({ page }) => {
    await standIn(page, { ...POD_MAP, pods: [], total: 3001, over: true })
    let others = 0
    page.on('request', (r) => { if (READS.test(r.url()) && !r.url().includes(POD_MAP_PATH)) others++ })
    await page.goto('/infra-map?cluster=self')
    await expect(page.getByTestId('infra-map-over')).toContainText('Pods: 3001 (the map draws up to 3000)')
    await page.waitForTimeout(2000)
    expect(others).toBe(0)
  })

  // the answers are the cluster's own from here
  test('shows a grant limited to namespaces only those, and says it may not read the nodes', async ({ page, request }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const user = await limitedUser(request, admin)
    let unbind = () => {}
    try {
      unbind = scopedRead()
      await page.addInitScript(() => { try { localStorage.setItem('i18nextLng', 'en') } catch { /* private mode */ } })
      await loginUI(page, user.email, PW)
      const answered = page.waitForResponse((r) => r.url().includes(`/api/v1${POD_MAP_PATH}`))
      await page.goto('/infra-map?cluster=self')
      const map = (await (await answered).json()) as { namespaces: string[]; read_namespaces: string[] | null }
      expect([map.namespaces, map.read_namespaces]).toEqual([['kube-system'], ['kube-system']])
      const namespaces = page.getByTestId('infra-map-namespaces').getByRole('button')
      // a row says the name and how many pods the namespace has
      await expect(namespaces).toHaveText([/^kube-system\s*\d+ pods?$/])
      await expect(page.getByText('Nodes: you do not have permission to read them')).toBeVisible()
      // another namespace asked by address is refused, with nothing of it shown
      await page.goto('/infra-map?cluster=self&namespace=default')
      await expect(page.getByText('You do not have permission to view pods')).toBeVisible()
      await expect(page.getByTestId('infra-map-namespaces')).toHaveCount(0)

      // the node list allowed: the nodes are drawn with their status
      await page.route(/\/api\/v1\/cluster\/nodes(\?|$)/, (route) => route.fulfill({ json: [{ name: 'e2e-stand-in', status: 'NotReady', labels: {} }] }))
      await page.goto('/infra-map?cluster=self')
      await expect(page.getByTestId('infra-map-problems')).toContainText('e2e-stand-in')
    } finally {
      unbind()
      await request.delete(`/api/v1/auth/admin/users/${user.id}`, { headers: bearer(admin), failOnStatusCode: false })
    }
  })

  test('drops the selection when the cluster is switched, though the other has an object of that name', async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('i18nextLng', 'en') } catch { /* private mode */ } })
    await page.goto('/infra-map?cluster=self&selected=Service%2Fkube-system%2Fkube-dns')
    const card = page.getByTestId('infra-map-selected')
    await expect(card).toContainText('kube-dns')
    await page.getByTestId('cluster-picker').click()
    await page.getByTestId('cluster-option-default').click()
    await expect(page.getByTestId('cluster-picker')).toContainText('default')
    await expect(page.getByTestId('infra-map-namespaces')).toContainText('kube-system')
    await expect(card).toHaveCount(0)
    await expect(page).not.toHaveURL(/[?&]selected=/)
  })

  // A browser keeps about sixteen WebGL contexts and warns when it drops the oldest: none is left behind.
  test('opens and leaves the 3D map twenty times without leaving a context behind', async ({ page }) => {
    test.setTimeout(180_000)
    const warnings: string[] = []
    page.on('console', (m) => { if (/webgl|context/i.test(m.text())) warnings.push(m.text()) })
    await standIn(page)
    await page.goto('/infra-map?cluster=self')
    const canvas = page.getByTestId('infra-map-canvas')
    const anyway = page.getByRole('button', { name: 'Open 3D anyway' })
    for (let i = 0; i < 20; i++) {
      await expect(canvas.or(anyway)).toBeVisible()
      if (await anyway.isVisible()) await anyway.click()
      await expect(canvas).toBeVisible()
      await page.locator('a[href^="/cluster-view"]').first().click()
      await expect(canvas).toHaveCount(0)
      await page.locator('a[href^="/infra-map"]').first().click()
    }
    expect(warnings.filter((w) => /too many|oldest context/i.test(w))).toEqual([])
  })
})
