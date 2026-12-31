import { test, expect, type APIRequestContext } from '@playwright/test'
import { turnToRow } from './list-pages'
import { sessionToken } from './session-token'

// A custom role (docs/features.md "Roles and permissions"): the sidebar shows only the groups its menu.* permissions name, and the
// dashboard overview is refused while the cluster has not bound the role's group kubeast:role:<slug> — the counts
// come from a cache that is not the user's identity, so they are served only to an identity that may list
// namespaces. Throwaway role and user, removed at the end.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const PW = 'E2e-custom-ui-pass1!'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

async function roleId(request: APIRequestContext, admin: string, name: string): Promise<number> {
  const body = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const items = (Array.isArray(body) ? body : body.items || []) as Array<{ id: number; name: string }>
  return items.find((r) => r.name.toLowerCase() === name.toLowerCase())!.id
}

test.describe('custom role in the UI', () => {
  test('the role window says a menu key only hides, and when a save ends the sessions of those holding the role', async ({ page, request }) => {
    test.setTimeout(60_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const roleName = `e2e-notice-${Date.now().toString(36)}`
    const role = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name: roleName, description: 'e2e', permissions: ['menu.workloads', 'resource.*.read'] } })
    expect(role.status(), await role.text()).toBe(201)
    const createdRole = withUndo((await role.json()).id, (i) => request.delete(`/api/v1/auth/admin/roles/${i}`, { headers: bearer(admin), failOnStatusCode: false }))
    try {
      await page.goto('/admin/roles')
      // the list pages as many roles as fit the screen; a new role comes last
      expect(await turnToRow(page, 'roles-pager', page.locator('tr', { hasText: roleName })), `${roleName} on a page of Roles`).toBe(true)
      await page.locator('tr', { hasText: roleName }).getByTitle(/^(Edit|편집|수정)$/).click()
      const notice = page.getByTestId('role-session-notice')
      const box = (key: RegExp) => page.locator('label').filter({ has: page.locator('span', { hasText: key }) }).locator('input[type="checkbox"]')
      await expect(page.getByTestId('role-menu-note')).toHaveText(/Hides the group in the sidebar|사이드바에서 그룹을 가립니다/)
      await expect(notice, 'nothing changed yet').toHaveCount(0)

      await box(/^resource\.\*\.create$/).check()
      await expect(notice, 'an added permission ends nothing').toHaveCount(0)
      await box(/^resource\.\*\.read$/).uncheck()
      await expect(notice).toHaveText(/ends the sessions|세션과 API 키 토큰이 끝나/)
      await box(/^resource\.\*\.read$/).check()
      await expect(notice).toHaveCount(0)

      const name = page.getByTestId('role-dialog').locator('input:not([type="checkbox"])').first()
      await name.fill(roleName.toUpperCase())
      await expect(notice, 'the same group').toHaveCount(0)
      await name.fill(`${roleName}-other`)
      await expect(notice).toHaveText(/ends the sessions|세션과 API 키 토큰이 끝나/)

      // a name another role holds apart from letter case is said under the field, and Save waits (auth-service refuses it)
      const taken = page.getByTestId('role-name-taken')
      const save = page.getByTestId('role-dialog').getByRole('button', { name: /^(Save|저장)$/ })
      await name.fill('ADMIN')
      await expect(taken).toHaveText(/built-in role Admin apart from letter case|기본 역할 Admin의 이름과 같습니다/)
      await expect(save, 'Save waits').toBeDisabled()
      await name.fill(roleName.toUpperCase())
      await expect(taken, 'its own name in capitals is free').toHaveCount(0)
      await expect(save).toBeEnabled()
    } finally {
      await request.delete(`/api/v1/auth/admin/roles/${createdRole}`, { headers: bearer(admin), failOnStatusCode: false })
    }
  })

  test('menu.* hides the other groups; the overview is refused until the cluster binds the group', async ({ page, request }) => {
    test.setTimeout(90_000)
    const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    const ts = Date.now().toString(36)
    const roleName = `e2e-menus-${ts}`
    const email = `e2e-menus-${ts}@kubeast.local`
    let userId = ''
    let customRoleId = 0
    try {
      const role = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name: roleName, description: 'e2e', permissions: ['menu.dashboard', 'menu.workloads', 'resource.*.read'] } })
      expect(role.status(), await role.text()).toBe(201)
      customRoleId = withUndo((await role.json()).id, (i) => request.delete(`/api/v1/auth/admin/roles/${i}`, { headers: bearer(admin), failOnStatusCode: false }))
      const created = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E menus', email, password: PW, role_id: await roleId(request, admin, 'Member') } })
      expect(created.status(), await created.text()).toBe(201)
      userId = madeUser((await created.json()).id, bearer(admin))
      const grant = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/self`, { headers: bearer(admin), data: { role: roleName } })
      expect(grant.ok(), await grant.text()).toBeTruthy()

      // The overview answers 403 to an identity the cluster lets read nothing; the admin keeps getting counts.
      const user = await login(request, email, PW)
      const overview = await request.get('/api/v1/cluster/overview?cluster=self', { headers: bearer(user), failOnStatusCode: false })
      expect(overview.status(), await overview.text()).toBe(403)
      // Refused either by the review itself (the impersonator may not act as an unbound group) or by its verdict.
      expect(await overview.text()).toMatch(/cannot impersonate|may not list namespaces/)
      const adminOverview = await request.get('/api/v1/cluster/overview?cluster=self', { headers: bearer(admin) })
      expect(adminOverview.ok()).toBeTruthy()
      expect((await adminOverview.json()).total_pods).toBeGreaterThan(0)

      // The sidebar: only the groups the role's menu permissions name.
      await page.context().clearCookies()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').first().fill(email)
      await page.locator('input[type="password"]').first().fill(PW)
      await page.locator('button[type="submit"]').first().click()
      await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20_000 })
      const nav = page.getByTestId('sidebar-nav')
      await expect(nav).toBeVisible()
      await expect(nav.getByRole('link', { name: /^Overview$|^개요$/ })).toBeVisible()
      const groupText = (await nav.innerText()).toUpperCase()
      expect(groupText).toContain('CORE')
      expect(groupText).toContain('WORKLOADS')
      for (const hidden of ['STORAGE', 'NETWORK', 'SECURITY', 'CONFIGURATION', 'HELM', 'CUSTOM RESOURCES', 'ADMIN']) expect(groupText, `${hidden} hidden`).not.toContain(hidden)
      expect(groupText).not.toMatch(/\bCLUSTER\b(?!\s*VIEW)/)

      // The dashboard itself shows the permission notice instead of the cluster's counts.
      await expect(page.getByTestId('forbidden-banner')).toBeVisible({ timeout: 15_000 })
      await expect(page.getByTestId('forbidden-banner')).toContainText(/administrator|관리자/)
      await expect(page.getByTestId('forbidden-banner')).not.toContainText(/kubeast:role:|auth\.impersonation/)
      // The count cards show no number rather than 0 (which would read as an empty cluster).
      await expect(page.getByTestId('stat-value-pods')).toHaveText('—')
    } finally {
      if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
      if (customRoleId) await request.delete(`/api/v1/auth/admin/roles/${customRoleId}`, { headers: bearer(admin), failOnStatusCode: false })
    }
  })
})

// Accounts made by the tests above are deleted after each test as well: a test that times out has its request context
// ended before its own finally runs, so the delete there never reaches the server. A second delete answers 404.
const madeUsers: { id: string; headers: Record<string, string> }[] = []
function madeUser<T>(id: T, headers: Record<string, string>): T {
  madeUsers.push({ id: String(id), headers })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeUsers.splice(0)) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers, failOnStatusCode: false })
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
