import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// The Pods screen's label choice: a name and a value picked, or a typed condition, shows the pods `kubectl get pods -l`
// shows, the address keeps it, and a namespace-scoped reader is told no label of another namespace.

const CLUSTER = 'self'
const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PW = 'E2e-labels-throwaway-1!'
const NS = 'e2e-pod-labels'
const OTHER = 'e2e-pod-labels-other'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

let kc = ''
const kubectl = (args: string) => execSync(`kubectl --kubeconfig ${kc} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const count = (selector: string) => kubectl(`-n ${NS} get pods -l '${selector}' -o name`).split('\n').filter(Boolean).length

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

const rows = (page: Page) => page.locator('table tbody tr.cursor-pointer')
const total = async (page: Page) =>
  Number(await page.getByTestId('pods-stat-cards').locator(':scope > *').first().locator(':scope > *').nth(1).innerText())
const same = async (page: Page, selector: string) => {
  await expect(async () => {
    const want = count(selector)
    await expect(rows(page)).toHaveCount(want, { timeout: 2_000 })
    expect(await total(page)).toBe(want)
  }).toPass({ timeout: 20_000 })
}
const labelsInAddress = (page: Page) => new URL(page.url()).searchParams.get('labels')
const typeCondition = async (page: Page, text: string) => {
  await page.getByTestId('pods-labels').click()
  await page.getByTestId('label-typed').fill(text)
  await page.getByTestId('label-add').click()
}

test.describe('Pods: filter by label', () => {
  test.beforeAll(() => {
    kc = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-podlabels-')), 'kubeconfig')
    fs.writeFileSync(kc, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
    for (const ns of [NS, OTHER]) kubectl(`create namespace ${ns}`)
    // the cluster lets the group of a reader of some namespaces read both, so only Kubeast's grant keeps OTHER's labels out
    for (const ns of [NS, OTHER]) kubectl(`-n ${ns} create rolebinding e2e-labels-view --clusterrole=view --group=kubeast:role:read`)
    for (const [name, labels] of [['a', 'e2e-tier=web,e2e-env=prod'], ['b', 'e2e-tier=web,e2e-env=dev'], ['c', 'e2e-tier=db']]) {
      kubectl(`-n ${NS} run ${name} --image=registry.k8s.io/pause:3.10 --restart=Never --labels=${labels}`)
    }
    kubectl(`-n ${OTHER} run x --image=registry.k8s.io/pause:3.10 --restart=Never --labels=e2e-elsewhere=yes`)
  })
  test.afterAll(() => {
    test.setTimeout(150_000)
    // waited out: a later run of beforeAll makes the same names again
    for (const ns of [NS, OTHER]) kubectl(`delete namespace ${ns} --ignore-not-found --wait=true --timeout=120s`)
  })

  test('a picked value and typed conditions show what kubectl shows, and the address keeps them', async ({ page }) => {
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)
    await expect(rows(page)).toHaveCount(3, { timeout: 20_000 })
    await page.getByTestId('pods-labels').click()
    await page.locator('[data-testid="label-name"][data-value="e2e-tier"]').click()
    await page.locator('[data-testid="label-value"][data-value="web"]').click()
    await same(page, 'e2e-tier=web')
    await page.reload()
    await same(page, 'e2e-tier=web')

    await typeCondition(page, 'e2e-env!=dev')
    await same(page, 'e2e-tier=web,e2e-env!=dev')
    // on a wide screen "Clear all" sits right after the last chip: the top of that X takes off its own condition only
    await page.setViewportSize({ width: 1600, height: 1000 })
    await page.getByRole('button', { name: /e2e-env!=dev/ }).click({ position: { x: 7, y: 3 } })
    await same(page, 'e2e-tier=web')
    await typeCondition(page, 'e2e-env!=dev')
    await same(page, 'e2e-tier=web,e2e-env!=dev')
    await page.getByRole('button', { name: /e2e-tier=web/ }).click()
    await same(page, 'e2e-env!=dev')
    await page.getByTestId('pods-labels-clear').click()
    await expect(rows(page)).toHaveCount(3)
    expect(labelsInAddress(page)).toBeNull()
  })

  test('a condition that cannot be read is said only when added, in Korean', async ({ page }) => {
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)
    await page.evaluate(() => localStorage.setItem('i18nextLng', 'ko'))
    await page.reload()
    await page.getByTestId('pods-labels').click()
    await page.getByTestId('label-typed').pressSequentially('e2e-env=!dev', { delay: 120 })
    await expect(page.getByTestId('label-problem')).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('label-problem')).toHaveText('레이블 값으로 쓸 수 없습니다: !dev')
    expect(labelsInAddress(page)).toBeNull()
  })

  test('a reader of one namespace is offered no label of another', async ({ page, request }) => {
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const email = `e2e-labels-${Date.now().toString(36)}@kubeast.local`
    const roles = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
    const member = (Array.isArray(roles) ? roles : roles.roles || roles.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
    const made = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E labels', email, password: PW, role_id: member.id } })
    expect(made.status()).toBe(201)
    const id = (await made.json()).id
    try {
      expect((await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: { role: 'Read', namespaces: [NS] } })).ok()).toBeTruthy()
      await page.context().clearCookies()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').first().fill(email)
      await page.locator('input[type="password"]').first().fill(PW)
      await page.locator('button[type="submit"]').first().click()
      await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20_000 })
      await page.goto(`/workloads/pods?cluster=${CLUSTER}`)
      await page.getByTestId('pods-labels').click()
      await expect(page.locator('[data-testid="label-name"][data-value="e2e-tier"]')).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('[data-testid="label-name"][data-value="e2e-elsewhere"]')).toHaveCount(0)
    } finally {
      await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: bearer(admin) })
    }
  })
})
