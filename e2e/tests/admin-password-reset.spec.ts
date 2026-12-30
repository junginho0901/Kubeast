import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// User Management → reset password. Another user's new password shows in a window. An admin resetting their own
// sees the same window — the server keeps that session, as a password change does — and closing it signs out to the
// login page, where the temporary password asks for a new one. A throwaway global admin does it, so the dev admin keeps its password.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''

async function login(request: APIRequestContext, email: string, password: string) {
  return request.post('/api/v1/auth/login', { data: { email, password }, failOnStatusCode: false })
}

test.use({ storageState: { cookies: [], origins: [] } })

test('an admin resetting their own password sees it, and signs in again with it', async ({ page, request }) => {
  const admin = { Authorization: `Bearer ${sessionToken(await login(request, ADMIN_EMAIL, ADMIN_PASSWORD))}` }
  const raw = await (await request.get('/api/v1/auth/roles', { headers: admin })).json()
  const adminRole = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name === 'Admin')
  const email = `e2e-selfreset-${Date.now()}@kubeast.local`
  const first = 'e2e-selfreset-first-pw'
  const created = await request.post('/api/v1/auth/admin/users', { headers: admin, data: { name: 'E2E self reset', email, password: first, role_id: adminRole.id } })
  expect(created.status(), await created.text()).toBe(201)
  const id = madeUser((await created.json()).id as string, admin)
  try {
    await page.goto('/login')
    await page.locator('input[autocomplete="email"]').first().fill(email)
    await page.locator('input[type="password"]').first().fill(first)
    await page.locator('button[type="submit"]').first().click()
    await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20000 })

    await page.goto('/admin/users')
    // the list pages as many rows as fit the screen: find the account by its email
    await page.getByTestId('admin-users-search').fill(email)
    const row = page.locator('tr').filter({ has: page.getByTestId(`user-detail-${email}`) })
    await row.getByTestId('user-reset-password').click({ timeout: 15000 })
    await page.getByTestId('confirm-dialog-ok').click()

    // the window stays: no sign-in page while it shows the password
    const result = page.getByTestId('reset-password-result')
    await expect(result.getByTestId('reset-password-self')).toHaveCount(1, { timeout: 15000 })
    const temp = (await result.getByTestId('reset-password-value').innerText()).trim()
    expect(temp).toMatch(/^[A-Za-z0-9]{16}$/)
    await page.waitForTimeout(1500)
    await expect(page).toHaveURL(/\/admin\/users/)

    await result.getByTestId('reset-password-done').click()
    await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
    expect((await login(request, email, first)).status(), 'the old password').toBe(401)
    const refused = await login(request, email, temp)
    expect(refused.status(), 'the temporary password alone').toBe(403)
    expect((await refused.json()).code).toBe('password_change_required')

    // the sign-in page asks for a password of one's own, and signs in with it
    const own = 'e2e-selfreset-own-phrase-9'
    await page.locator('input[autocomplete="email"]').first().fill(email)
    await page.locator('input[type="password"]').first().fill(temp)
    await page.locator('button[type="submit"]').first().click()
    await expect(page.getByTestId('login-new-password-step')).toBeVisible({ timeout: 15000 })
    await page.getByTestId('login-new-password').fill(own)
    await page.getByTestId('login-new-password-confirm').fill(own)
    await page.getByTestId('login-new-password-submit').click()
    await expect(page).not.toHaveURL(/\/login/, { timeout: 20000 })
    expect((await login(request, email, temp)).status(), 'the temporary password afterwards').toBe(401)
    expect((await login(request, email, own)).status(), 'the password of one\'s own').toBe(200)
  } finally {
    await request.delete(`/api/v1/auth/admin/users/${id}`, { headers: admin, failOnStatusCode: false })
  }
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
